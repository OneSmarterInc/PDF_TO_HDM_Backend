export function fieldSequenceEnabled(env={}) {
  const value=env.OCR_FIELD_SEQUENCE??'0';
  if(!['0','1'].includes(value))throw Error('OCR_FIELD_SEQUENCE must be 0 or 1');
  return value==='1';
}

export function orderFieldTargets(fields,page) {
  const priority=target=>{
    const field=page.fields[target.index];
    if(field.label==='Claim reference number')return -1;
    if(field.group!=='Patient')return 3;
    return ({'Patient name':0,'Date of birth':1,'Address':2})[field.label]??3;
  };
  return [...fields].sort((a,b)=>priority(a)-priority(b));
}

export function fieldCompletionGate({page,index}) {
  if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(index)||index<0)
    throw Error('Invalid field completion gate');
  return `field-complete-${page}-${index}.json`;
}
