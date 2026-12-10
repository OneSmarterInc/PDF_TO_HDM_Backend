import test from 'node:test';
import assert from 'node:assert/strict';
import {pdfRenderTimeoutMs,pageOcrTimeoutMs} from '../deployment-config.mjs';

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

test('page OCR allows twenty minutes without reducing larger document budgets',()=>{
 assert.equal(pageOcrTimeoutMs(1,{}),1200000);
 assert.equal(pageOcrTimeoutMs(2,{}),1200000);
 assert.equal(pageOcrTimeoutMs(30,{}),2700000);
 assert.equal(pageOcrTimeoutMs(1,{OCR_PAGE_TIMEOUT_SECONDS:'1800'}),1800000);
 assert.equal(pdfRenderTimeoutMs({}),300000);
});
test('invalid page OCR configuration fails instead of disabling the timeout',()=>{
 for(const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '3601']) {
  assert.throws(()=>pageOcrTimeoutMs(1,{OCR_PAGE_TIMEOUT_SECONDS:value}),/OCR_PAGE_TIMEOUT_SECONDS/);
 }
 for(const pages of [0,-1,1.5,31,NaN]) assert.throws(()=>pageOcrTimeoutMs(pages,{}),/page count/);
});
