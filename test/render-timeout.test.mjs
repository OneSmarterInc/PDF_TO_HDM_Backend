import test from 'node:test';
import assert from 'node:assert/strict';
import {pdfRenderTimeoutMs} from '../deployment-config.mjs';

test('PDF rendering defaults to five minutes and accepts a seconds override',()=>{
 assert.equal(pdfRenderTimeoutMs({}),300000);
 assert.equal(pdfRenderTimeoutMs({OCR_PDF_RENDER_TIMEOUT_SECONDS:'300'}),300000);
 assert.equal(pdfRenderTimeoutMs({OCR_PDF_RENDER_TIMEOUT_SECONDS:'600'}),600000);
});
test('invalid render timeouts cannot silently disable the processing deadline',()=>{
 for(const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '3601']) {
  assert.throws(()=>pdfRenderTimeoutMs({OCR_PDF_RENDER_TIMEOUT_SECONDS:value}),/OCR_PDF_RENDER_TIMEOUT_SECONDS/);
 }
});
