const passed=f=>f?.verification?.status==='passed' && f.value && !f.verificationPending;
const find=(p,label,group)=>p.fields?.find(f=>f.label===label&&(!group||group===f.group));
const read=f=>f?.value||(!f?.reviewed&&!f?.blankConfirmed&&f?.rawValue)||'';
const target=(page,field)=>field?.bbox?{page:page.number,label:field.label,bbox:field.bbox}:null;
const amountTargets=(page,labels)=>labels.map(label=>target(page,find(page,label,page.type==='Payment explanation'?'Claim payment totals':undefined))).filter(Boolean);
const add=(p,label,value,source='Calculated from verified amounts',targets=[],group)=>{
 if(value)p.details.push({label,value,source,targets:targets.filter(Boolean),group});
};
const money=c=>(c/100).toFixed(2)+' USD';
function cents(p,label,group){
 const f=find(p,label,group);
 if(!passed(f)||!/^[-]?\d{1,11}(?:\.\d{1,2})?$/.test(f.value))return null;
 return Math.round(Number(f.value)*100);
}
function serviceRange(value){
 const m=/^(\d\d)(\d\d)\s*(\d\d)(\d\d)(\d\d)$/.exec(value);
 if(!m)return [];
 const [,a,b,c,d,y]=m;
 // Never infer a previous year across a rollover.
 if(a+b>c+d)return [];
 const dates=[a+'/'+b+'/'+y,c+'/'+d+'/'+y];
 return dates.every(s=>{
  const [month,day,yr]=s.split('/').map(Number);
  return month>0&&month<=12&&day>0&&day<=new Date(Date.UTC(2000+yr,month,0)).getUTCDate();
 })?dates:[];
}
function splitFields(p){
 const glossary=new Map();
 for(const line of (p.explanations||'').split('\n')){
  const m=/^([A-Z]{0,3}\d{1,3}|CO|PR|OA|PI)\.?\s+(.+)$/i.exec(line.trim());
  if(m)glossary.set(m[1].toUpperCase(),m[2]);
 }
 for(const f of p.fields||[]){
  const v=read(f).trim();
  if(!v)continue;
  const put=(k,s)=>add(p,k,s,(passed(f)?'From verified field':'OCR · verify')+' · '+f.label,[target(p,f)],f.group);
  const parts=(re,...keys)=>{
   const match=re.exec(v);
   if(match)keys.forEach((k,i)=>put(k,match[i+1]));
  };
  if(f.label==='Claim reference number')put('ICN',v.replace(/^ICN\s*/i,''));
  if(f.label==='Document control number')put('DCN',v);
  if(f.label==='City / state')parts(/^([A-Z .'-]+?)\s+([A-Z]{2})$/i,'Patient city','Patient state');
  if(f.label==='ZIP / telephone')parts(/^(\d{5}(?:-?\d{4})?)\s+(\(?\d{3}\)?[ -]?\d{3}[ -]?\d{4})$/,'Patient ZIP','Patient phone');
  if(f.label==='Signing provider')parts(/,\s*([A-Z]{2,8})$/,'Signing provider credentials');
  if(f.label==='Patient name'&&(f.reviewed||f.userEdited||v.includes(','))){
   p.details=p.details.filter(d=>!/^Patient (first name|last name|middle initial)$/.test(d.label));
   parts(/^([^,\n]+)\s*,\s*([A-Z'-]+)(?:\s+([A-Z]))?$/i,'Patient last name','Patient first name','Patient middle initial');
  }
  if(f.label==='Attending provider')parts(/^LAST\s+(.+?)\s+F(?:I|1)?RST\s+(.+)$/i,'Attending last name','Attending first name');
  if(f.label==='Statement period')parts(/^(\d\d\/\d\d\/\d{4})\s+(\d\d\/\d\d\/\d{4})$/,'Statement from','Statement through');
  if(f.label==='Payer name'&&/^Payer [12]$/.test(f.group))put(f.group==='Payer 1'?'Primary payer':'Secondary payer',v);
  if(f.label==='Service dates as printed'){
   const [start,end]=serviceRange(v);
   put(f.group+' · From (year from end date)',start);put(f.group+' · Through',end);
  }
  const explain=code=>add(p,f.group+' · '+code,glossary.get(code),'Printed glossary excerpt · verify',[target(p,{label:code,bbox:p.glossaryBoxes?.[code]})],f.group);
  if(f.label==='Adjustment code'){
   const m=/^(CO|PR|OA|PI)-?(\d{1,3})\.?$/.exec(v);
   if(!m){put(f.group+' · Unresolved code',v);continue;}
   put(f.group+' · Group',m[1]);put(f.group+' · Reason',m[2]);
   for(const code of [m[1],m[2],m[1]+m[2]])explain(code);
  }
  if(f.label==='Remark codes')for(const code of v.replace(/^MOA\s+/,'').split(/[, ]+/)){
   if(/^[A-Z]{1,3}\d{1,4}$/.test(code)){put('Remark code',code);explain(code);}
  }
 }
}
const total=p=>cents(p,'Total charges')??cents(p,'Total charge');
const payment=(p,label)=>cents(p,label,'Claim payment totals');
function reconcile(p){
 if(p.type!=='Payment explanation'){
  const billed=total(p),paid=cents(p,'Prior payment')??cents(p,'Amount paid on claim');
  if(billed!==null&&paid!==null)add(p,'Charges less prior payments (before adjustments)',money(billed-paid),undefined,
   amountTargets(p,['Total charges','Total charge','Prior payment','Amount paid on claim']),'Financial');
  return;
 }
 const [bill,allowed,paid,ded,coin,adj]=['Billed amount','Allowed amount','Provider paid','Deductible','Coinsurance','Adjustments total'].map(k=>payment(p,k));
 if(![bill,paid,ded,coin,adj].includes(null)){
  const gap=bill-paid-ded-coin-adj;
  add(p,'Unexplained balance',gap===0?'Balanced (0.00 USD)':money(gap)+' · Check adjustments','Billed − paid − deductible − coinsurance − adjustments',
   amountTargets(p,['Billed amount','Provider paid','Deductible','Coinsurance','Adjustments total']),'Claim payment totals');
 }
 if(![allowed,ded,coin,paid].includes(null)&&allowed>ded+coin+paid){
  add(p,'Possible payment gap',money(allowed-ded-coin-paid)+' · Check reductions before inferring underpayment','Allowed − deductible − coinsurance − paid',
   amountTargets(p,['Allowed amount','Deductible','Coinsurance','Provider paid']),'Claim payment totals');
 }
}
function match(c,p){
 if(p.fields.filter(f=>f.label==='Claim reference number').length>1)return;
 const account=find(c,c.type==='Hospital claim'?'Patient control number':'Patient account');
 const pairs=[[account,find(p,'Payment account number')],[find(c,'Document control number'),find(p,'Claim reference number')]];
 const evidence=[];
 let candidate=false,strong=false;
 for(const [a,b] of pairs){
  const x=read(a).replace(/^DCN\s+/i,'').trim(),y=read(b).replace(/^(ACNT|ICN)\s+/i,'').trim();
  if(!/^[A-Z0-9-]{5,40}$/i.test(x)||!y)continue;
  if(x===y){evidence.push(target(c,a),target(p,b));candidate=true;if(passed(a)&&passed(b))strong=true;}
  else if(passed(a)&&passed(b))return;
 }
 if(!candidate)return;
 const date=find(p,'Service dates as printed');
 const start=passed(date)&&serviceRange(date.value)[0];
 const sameDate=start&&c.fields.some(f=>f.label==='Service date from'&&passed(f)&&f.value.replace(/\/20(\d\d)$/,'/$1')===start);
 const charge=total(c),billed=payment(p,'Billed amount');
 const comparable=charge!==null&&billed!==null;
 return {c,p,evidence,confirmed:strong&&(sameDate||(comparable&&charge===billed)),difference:comparable?charge-billed:null};
}
export function deriveDetails(pages){
 const claims=[],payments=[];
 for(const p of pages){
  p.details=[...(p.observations||[])];
  if(p.knownBlank)add(p,'Form','Blank template','Exact reference match');
  if(/^(Professional|Hospital) claim$/.test(p.type))claims.push(p);
  else if(p.type==='Payment explanation')payments.push(p);
  else continue;
  splitFields(p);reconcile(p);
 }
 const links=claims.flatMap(c=>payments.map(p=>match(c,p))).filter(Boolean);
 for(const link of links){
  const {c,p,confirmed,difference,evidence}=link;
  const unique=!links.some(other=>other!==link&&(other.c===c||other.p===p));
  const trusted=confirmed&&unique;
  const why=trusted?'Verified identifier and supporting date or amount':'Possible match · verify identifiers';
  add(c,'Payment explanation','Page '+p.number,why,evidence,'Related pages');
  add(p,'Claim','Page '+c.number,why,evidence,'Related pages');
  if(trusted&&difference!==null)add(p,'Claim charge less billed amount',money(difference)+(difference?' · Check difference':''),undefined,
   [...amountTargets(c,['Total charges','Total charge']),...amountTargets(p,['Billed amount'])],'Claim payment totals');
 }
}
