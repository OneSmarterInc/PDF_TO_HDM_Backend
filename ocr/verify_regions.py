"""Re-read disputed value cells from padded, border-cleaned crops."""

import sys,json,pathlib,unicodedata,os,time
from contextlib import closing
detail = os.getenv('OCR_PROFILE_DETAIL') == '1'
script_start = time.perf_counter() if detail else 0
cpu_start = time.process_time() if detail else 0

import cv2

import numpy as np

import pypdfium2 as pdfium

from PIL import Image

from engine_cache import get_engine
import low_memory
from crop_evidence import optional_cell_blank
from crop_layout import single_line_crop
from field_sequence import wait_for_comparison
if detail:
    from rapid_profile import attach
    imports_ms = (time.perf_counter()-script_start)*1000

folder=pathlib.Path(sys.argv[1]); jobs=json.loads(pathlib.Path(sys.argv[2]).read_text(encoding='utf-8'))

if os.getenv('OCR_LIMIT_OPENCV_THREADS', '1') == '1':
    cv2.setNumThreads(1)
neural_threads = os.getenv('OCR_NEURAL_THREADS')
clock = time.perf_counter
started = clock()
# By default the detector enlarges each crop until its short side is 736 px.
# A two-line cell then costs 2 to 2.5 MP (about 600 MB). The page is already
# rendered at twice the OCR size, so small hosts use a 384 px short side.
crop_settings=low_memory.crop_detector_settings()
engine, reused=get_engine('crop', intra_op_num_threads=min(2,int(neural_threads or '2')),
                inter_op_num_threads=1, **crop_settings)
timings = dict(rapidCropInitMs=(clock()-started)*1000, cropRasterMs=0, cropPrepareMs=0,
               rapidCropInferenceMs=0, rapidCropCalls=0, cropEncodeAndWriteMs=0, ovisImagePrepareMs=0)
timings['rapidCropReuseCalls'] = int(reused)
if detail:
    timings['rapidCropImportsMs'] = imports_ms
    attach(engine, 'rapidCrop', timings)

out=[]; cache={}
ovis_batch=[]

def emit_ovis_batch():
    if not ovis_batch:
        return
    started=clock()
    if len(ovis_batch)==1:
        print('OVIS_CROP:'+json.dumps(ovis_batch[0][0]),flush=True)
    else:
        # At most three full-size baseline crops with a numbered margin and a border.
        row_width=688
        rows=[]
        for crop, image in ovis_batch:
            row=np.full((image.shape[0]+12,row_width),255,dtype=np.uint8)
            row[6:-6,44:44+image.shape[1]]=image
            cv2.rectangle(row,(42,2),(row_width-2,row.shape[0]-3),0,1)
            cv2.putText(row,crop['id'],(4,min(27,row.shape[0]-4)),cv2.FONT_HERSHEY_SIMPLEX,.65,0,2)
            rows.append(row)
        first=ovis_batch[0][0]
        name=f"ovis-batch-{first['page']}-{first['index']}.png"
        if cv2.imwrite(str(folder/name),np.vstack(rows)):
            print('OVIS_BATCH:'+json.dumps({'file':name,'crops':[crop for crop,_ in ovis_batch]}),flush=True)
        else:
            for crop,_ in ovis_batch:
                print('OVIS_CROP:'+json.dumps(crop),flush=True)
    ovis_batch.clear()
    timings['ovisImagePrepareMs'] += (clock()-started)*1000

def render_crop_page(pdf, number, angle):
    # One grayscale array per enlarged page. The values equal the previous
    # per-crop BGR-to-gray conversion, without the PIL, RGB and BGR page copies
    # (about 450 MB at 6600 px).
    with closing(pdf[number-1]) as page:
        width, height = page.get_size()
        with closing(page.render(scale=min(8.0,6600/max(width,height)))) as bitmap:
            pixels = bitmap.to_numpy()
            if pixels.ndim != 3 or pixels.shape[2] not in (3, 4):
                raise ValueError('Unexpected page bitmap format')
            code = cv2.COLOR_BGRA2GRAY if pixels.shape[2] == 4 else cv2.COLOR_BGR2GRAY
            if angle:
                # Channels rotate independently, so the order does not matter.
                with Image.fromarray(pixels[:, :, :3]) as rendered:
                    with rendered.rotate(angle,resample=Image.Resampling.BICUBIC,expand=False,fillcolor='white') as rotated:
                        gray = cv2.cvtColor(np.asarray(rotated),cv2.COLOR_BGR2GRAY)
            else:
                gray = cv2.cvtColor(pixels,code)
            del pixels
    return gray, width, height

pdf=pdfium.PdfDocument(folder/'input.pdf')

pages=json.loads((folder/'pages.json').read_text(encoding='utf-8'))

for job in jobs:

    number=job['page']

    if number not in cache:
        started = clock()

        cache.clear()  # Keep only one enlarged page in memory.

        angle=pages[number-1].get('rotationDegrees',0)
        cache[number],page_width,page_height=render_crop_page(pdf,number,angle)
        timings['cropRasterMs'] += (clock()-started)*1000

    started = clock()
    image=cache[number];b=job['bbox'];height,width=image.shape[:2]

    original=pages[number-1]

    x0,y0,x1,y1=[int(round(b[k]*(width/original['width'] if k.startswith('x') else height/original['height']))) for k in ['x0','y0','x1','y1']]

    adjusted = None
    if job.get('layout'):
        from crop_bounds import refine_box
        rect=(x0,y0,x1,y1)
        refined=refine_box(image,rect,job['label'],job['layout'],job.get('overlapsAbove',False),
                           job.get('sharedProcedure',False))
        if refined != rect:
            x0,y0,x1,y1=refined
            adjusted={'x0':x0*original['width']/width,'x1':x1*original['width']/width,
                      'y0':y0*original['height']/height,'y1':y1*original['height']/height}

    crop=image[max(0,y0):min(height,y1),max(0,x0):min(width,x1)].copy()
    del image

    if crop.size==0:continue

    gray=crop  # The cached page is already grayscale.

    original_gray=gray.copy()
    crop_file=f"zoom-{number}-{job['index']}.png"
    if job.get('localSequence'):
        print('LOCAL_CROP:'+json.dumps({'page':number,'index':job['index']}),flush=True)

    if job.get('ovis'):
        model_started=clock()
        model_file='ovis-'+crop_file
        # Give the vision encoder fewer patches while keeping the entire crop.
        model_crop=cv2.copyMakeBorder(original_gray,12,12,12,12,cv2.BORDER_CONSTANT,value=255)
        height_px,width_px=model_crop.shape
        scale=min(1,640/width_px,128/height_px)
        if scale<1:
            size=(max(1,round(width_px*scale)),max(1,round(height_px*scale)))
            model_crop=cv2.resize(model_crop,size,interpolation=cv2.INTER_AREA)
        if cv2.imwrite(str(folder/model_file),model_crop):
            model_crop_event={'page':number,'index':job['index'],'file':model_file}
            if job['ovis']=='composite':
                model_crop_event['id']=str(len(ovis_batch)+1)
                ovis_batch.append((model_crop_event,model_crop))
            else:
                print('OVIS_CROP:'+json.dumps(model_crop_event),flush=True)
        timings['ovisImagePrepareMs'] += (clock()-model_started)*1000
        if len(ovis_batch)==3:
            emit_ovis_batch()

    ink=cv2.threshold(gray,0,255,cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU)[1]

    # Bridge small scan gaps in rules, then remove only long line segments.

    h_closed=cv2.morphologyEx(ink,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_RECT,(9,1)))

    v_closed=cv2.morphologyEx(ink,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_RECT,(1,9)))

    horizontal=cv2.morphologyEx(h_closed,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_RECT,(max(80,int(crop.shape[1]*.5)),1)))

    vertical=cv2.morphologyEx(ink,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_RECT,(1,max(60,int(crop.shape[0]*.95)))))

    gray[cv2.dilate(horizontal|vertical,np.ones((3,3),np.uint8))>0]=255

    # Thin printed vertical separators can be broken or shorter than the crop.

    # Limit by stroke width so digit stems are not treated as table rules.

    thin=cv2.morphologyEx(ink,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_RECT,(1,max(30,int(crop.shape[0]*.55)))))

    cc,ll,ss,_=cv2.connectedComponentsWithStats(thin,8)

    for k in range(1,cc):

        if any(t in job['label'].lower() for t in ['charge','amount','balance','date of birth','days / units']) and ss[k,cv2.CC_STAT_WIDTH]<=max(2,round(width/page_width*.5)):

            gray[cv2.dilate((ll==k).astype(np.uint8),np.ones((1,3),np.uint8))>0]=255

    count,labels,stats,_=cv2.connectedComponentsWithStats((gray<160).astype(np.uint8),8)

    for i in range(1,count):

        if stats[i,cv2.CC_STAT_AREA]<9:gray[labels==i]=255

    points=cv2.findNonZero((gray<160).astype(np.uint8))

    blank_evidence=optional_cell_blank(gray,width/page_width,height/page_height)
    if points is not None:

        x,y,w,h=cv2.boundingRect(points);gray=gray[y:y+h,x:x+w]

    single=not any(word in job['label'].lower() for word in ['provider','facility','address','plan']) or 'NPI' in job['label']
    timings['cropPrepareMs'] += (clock()-started)*1000

    def prepare_tesseract_crop():
        started = clock()
        cv2.imwrite(str(folder/crop_file),cv2.copyMakeBorder(gray,20,20,20,20,cv2.BORDER_CONSTANT,value=255))

        reading={'page':number,'index':job['index'],'cropFile':crop_file,'single':single,'blankEvidence':bool(blank_evidence)}

        small_file='small-'+crop_file
        padded_gray=cv2.copyMakeBorder(gray,20,20,20,20,cv2.BORDER_CONSTANT,value=255)
        cv2.imwrite(str(folder/small_file),cv2.resize(padded_gray,None,fx=.5,fy=.5,interpolation=cv2.INTER_AREA))
        timings['cropEncodeAndWriteMs'] += (clock()-started)*1000
        reading['smallCropFile']=small_file
        return reading

    tess_crop = None
    if job.get('parallelReaders'):
        tess_crop = prepare_tesseract_crop()
        print('TESSERACT_CROP:'+json.dumps(tess_crop),flush=True)

    variants=[]
    previous_variant=None

    for variant in [original_gray,gray]:

        if previous_variant is not None and np.array_equal(previous_variant,variant):
            # These are variants of ONE reader, not independent reader votes.
            # Keep both evidence entries without repeating identical inference.
            variants.append({**variants[-1],'durationMs':0})
            timings['rapidCropIdenticalVariantReuseCalls']=timings.get('rapidCropIdenticalVariantReuseCalls',0)+1
            continue

        line=single_line_crop(variant) if job.get('rapidSingleLine') and not single else None
        rapid_single=single or line is not None
        padded=cv2.copyMakeBorder(line if line is not None else variant,20,20,20,20,cv2.BORDER_CONSTANT,value=255)

        variant_started=time.perf_counter()
        started = clock()
        result,_=engine(padded,use_det=not rapid_single,use_cls=False)
        if line is not None:
            timings['rapidSingleLineCalls']=timings.get('rapidSingleLineCalls',0)+1
            # An uncertain line recognition must retain the original detector
            # path, not silently reduce evidence to obtain a faster result.
            if not result or any(not r[0].strip() or float(r[1]) < .90 for r in result):
                padded=cv2.copyMakeBorder(variant,20,20,20,20,cv2.BORDER_CONSTANT,value=255)
                result,_=engine(padded,use_det=True,use_cls=False)
                rapid_single=False
                timings['rapidSingleLineFallbackCalls']=timings.get('rapidSingleLineFallbackCalls',0)+1
                timings['rapidCropCalls'] += 1
        timings['rapidCropInferenceMs'] += (clock()-started)*1000
        timings['rapidCropCalls'] += 1

        readings=[(r[0],r[1]) if rapid_single else (r[1],r[2]) for r in result or []]

        variants.append({'text':unicodedata.normalize('NFKC',' '.join(r[0] for r in readings)),

                         'confidence':min([float(r[1])*100 for r in readings],default=0),
                         'durationMs':(time.perf_counter()-variant_started)*1000})
        previous_variant=variant

    reading = tess_crop if job.get('parallelReaders') else prepare_tesseract_crop()
    if adjusted:
        reading['cropBounds']=adjusted
    reading.update(**variants[1],variants=variants)
    out.append(reading)

    print('FIELD_RESULT:'+json.dumps(reading),flush=True)
    if job.get('waitForComparison'):
        wait_for_comparison(folder,number,job['index'])

emit_ovis_batch()
pdf.close()

pathlib.Path(sys.argv[3]).write_text(json.dumps(out),encoding='utf-8')
if os.getenv('OCR_PROFILE') == '1':
    if detail:
        timings['rapidCropScriptWallMs'] = (time.perf_counter()-script_start)*1000
        timings['rapidCropProcessCpuMs'] = (time.process_time()-cpu_start)*1000
    print('OCR_CHILD_TIMING:'+json.dumps(timings), flush=True)
