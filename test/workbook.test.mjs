import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import ExcelJS from 'exceljs';
test('portable workbook preserves literal text, identifiers, money, blanks and checkbox choices',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'clarity-workbook-'));try{
  const input=path.join(dir,'input.json'),output=path.join(dir,'result.xlsx');const doc={pages:[{number:1,type:'Professional claim',fields:[{group:'Patient',label:'Patient name',value:'=HYPERLINK("https://invalid")',reviewed:true},{group:'Identifiers',label:'Patient account',value:'001234567890',reviewed:true},{group:'Financial',label:'Total charge',value:'123.45',reviewed:true},{group:'Patient',label:'Address',value:'',reviewed:true},{group:'Clinical',label:'ICD-9 diagnosis 3',value:'',blankConfirmed:true},{group:'Checkbox selections',label:'Outside laboratory',value:'No',kind:'checkbox',options:[{label:'Yes',state:'unselected'},{label:'No',state:'selected'}]}],serviceLines:[]}]};
  doc.pages.push({number:2, fields:[{label:'Patient gender',kind:'checkbox',value:'Male',options:[{label:'Male',state:'selected'},{label:'Female',state:'unselected'}]}],text:'Optional raw text'});
  for (const includeRaw of [false,true]) {
   await fs.writeFile(input,JSON.stringify({...doc,includeRaw}));
   await promisify(execFile)(process.execPath,['excel/build.mjs',input,output]);
   const workbook=new ExcelJS.Workbook();
   await workbook.xlsx.readFile(output);
   assert.equal(workbook.worksheets.length,1);
   const sheet=workbook.worksheets[0];
   assert.equal(sheet.columnCount,2);
   assert.deepEqual(sheet.getRow(1).values.slice(1),['Fields','Value']);
   assert.equal(sheet.getCell('A2').value,'Page 1');
   assert.equal(sheet.getCell('B3').value,doc.pages[0].fields[0].value);
   assert.equal(sheet.getCell('B3').formula,undefined);
   assert.equal(sheet.getCell('B4').value,'001234567890');
   assert.equal(sheet.getCell('B5').value,123.45);
   assert.equal(sheet.getCell('B5').numFmt,'#,##0.00');
   assert.ok(!sheet.getCell('B6').value);
   assert.ok(!sheet.getCell('B7').value);
   assert.equal(sheet.getCell('B8').value,'No');
   assert.equal(sheet.getCell('A9').value,'Page 2');
   assert.equal(sheet.getCell('A10').value,'Patient gender');
   assert.equal(sheet.getCell('B10').value,'Male');
   assert.equal(sheet.getCell('A11').value,includeRaw?'Raw OCR text':null);
   assert.equal(sheet.views[0].ySplit,1);
  }
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
