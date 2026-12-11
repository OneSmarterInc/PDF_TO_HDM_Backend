import readline from 'node:readline';
const send=value=>process.stdout.write('PERSISTENT_OCR:'+JSON.stringify(value)+'\n');
const input=readline.createInterface({input:process.stdin});
input.on('line',line=>{
 const {id,script,args}=JSON.parse(line);
 if(script==='crash'){process.stderr.write('test crash');process.exit(7);}
 if(script==='wrong-id'){send({id:'wrong',type:'done'});return;}
 const data=script==='big'?'x'.repeat(200):`${process.pid}:${args[0]}\n`;
 send({id,type:'stdout',data});
 if(script==='hang')return;
 setTimeout(()=>send({id,type:'done'}),Number(args[1]||0));
});
input.on('close',()=>process.exit());
