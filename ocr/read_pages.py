"""Local neural OCR. Outputs positions and readings, never interprets document instructions."""
import sys, json, pathlib, unicodedata, os, time
detail = os.getenv('OCR_PROFILE_DETAIL') == '1'
script_start = time.perf_counter() if detail else 0
cpu_start = time.process_time() if detail else 0
import cv2
from engine_cache import get_engine
if detail:
    from rapid_profile import attach
    imports_ms = (time.perf_counter()-script_start)*1000
folder=pathlib.Path(sys.argv[1])
cv2.setNumThreads(1)
threads = int(os.getenv('OCR_NEURAL_THREADS', min(4, max(1, (os.cpu_count() or 1) // 2))))
clock = time.perf_counter if os.getenv('OCR_PROFILE') == '1' else lambda: 0
started = clock()
engine, reused=get_engine('page', intra_op_num_threads=threads, inter_op_num_threads=1, det_limit_side_len=1200, max_side_len=3300)
timings = dict(rapidPageInitMs=(clock()-started)*1000, rapidPageInferenceMs=0, rapidPageOutputMs=0, rapidPageCalls=0)
timings['rapidPageReuseCalls'] = int(reused)
if detail:
    timings['rapidPageImportsMs'] = imports_ms
    attach(engine, 'rapidPage', timings)
    first_inference = True
pages=json.loads((folder/'pages.json').read_text(encoding='utf-8'))
selected = {int(number) for number in sys.argv[2:]}
for page in pages:
    if selected and page['number'] not in selected:
        continue
    started = clock()
    result,_=engine(str(folder/f"page-{page['number']}.png"))
    elapsed = (clock()-started)*1000
    timings['rapidPageInferenceMs'] += elapsed
    if detail and first_inference:
        timings['rapidPageFirstInferenceMs'] = elapsed
        first_inference = False
    timings['rapidPageCalls'] += 1
    started = clock()
    tokens=[]
    for polygon,text,score in result or []:
        tokens.append({'text':unicodedata.normalize('NFKC',text),'confidence':round(float(score)*100,2),
                       'bbox':{'x0':min(p[0] for p in polygon),'x1':max(p[0] for p in polygon),
                               'y0':min(p[1] for p in polygon),'y1':max(p[1] for p in polygon)}})
    (folder/f"neural-{page['number']}.json").write_text(json.dumps(tokens),encoding='utf-8')
    timings['rapidPageOutputMs'] += (clock()-started)*1000
    print(f"Completed neural OCR page {page['number']}",flush=True)
    print(f"NEURAL_PAGE_READY:{page['number']}",flush=True)
if os.getenv('OCR_PROFILE') == '1':
    if detail:
        timings['rapidPageScriptWallMs'] = (time.perf_counter()-script_start)*1000
        timings['rapidPageProcessCpuMs'] = (time.process_time()-cpu_start)*1000
    print('OCR_CHILD_TIMING:'+json.dumps(timings), flush=True)
