import test from 'node:test';
import assert from 'node:assert/strict';
import {applyThreeReaderComparison} from '../ocr/accuracy.mjs';

test('highlight follows the refined crop while both readers must still agree on a valid NPI',()=>{
  const cropBounds={x0:12,x1:140,y0:2,y1:20};
  for(const [text,other,expected] of [
    ['1234567893','1234567893','1234567893'],
    ['234567893','234567893',''],
    ['1234567890','1234567890',''],
    ['1234567893','234567893',''],
  ]){
    const field={label:'Rendering provider ID',bbox:{...cropBounds,x0:21}};
    applyThreeReaderComparison(field,{cropBounds,text,independent:{text:other}},'test',1,0,null,{twoReaders:true});
    assert.deepEqual(field.bbox,cropBounds);
    assert.deepEqual(field.ocrComparison.bbox,cropBounds);
    assert.equal(field.value,expected);
    assert.equal(field.ocrComparison.needsReview,!expected);
  }
});
