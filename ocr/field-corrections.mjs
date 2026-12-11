// Apply durable user decisions after OCR, while keeping stable field indexes.
export function mergeFieldCorrections(doc,corrections={}){
  const labels=['Service date from','Service date to','Place of service','Emergency indicator','CPT / HCPCS','Modifiers','Diagnosis pointer','Charge','Days / units','EPSDT / family plan','ID qualifier','Rendering provider ID'];
  for(const {page,index,field} of Object.values(corrections)){
    const target=doc.pages?.[page]?.fields?.[index];
    if(!target||target.group!==field.group||target.label!==field.label)throw Error('Saved field identity changed');
    doc.pages[page].fields[index]=structuredClone(field);
    if(/^Service \d+$/.test(field.group)){
      const line=doc.pages[page].serviceLines?.find(row=>row.line===Number(field.group.split(' ')[1]));
      const column=labels.indexOf(field.label);
      if(line&&column>=0)line.values[column]=field.value;
      const extra={'Revenue code':'revenueCode','Service description':'description','Non-covered charges':'nonCovered'}[field.label];
      if(line&&extra)line[extra]=field.value;
    }
  }
  return doc;
}
