import sys, json, pathlib, os, time
from contextlib import ExitStack, closing
import pypdfium2 as pdfium
import cv2
import numpy as np
from PIL import Image

if os.getenv('OCR_LIMIT_OPENCV_THREADS') == '1':
    cv2.setNumThreads(1)

def straighten(image):
    gray=np.array(image.convert('L'))
    lines=cv2.HoughLinesP(cv2.Canny(gray,80,180),1,np.pi/1800,threshold=100,minLineLength=gray.shape[1]*.35,maxLineGap=20)
    angles=[]
    for x0,y0,x1,y1 in (lines.reshape(-1,4) if lines is not None else []):
        if x1==x0:continue
        angle=float(np.degrees(np.arctan((int(y1)-int(y0))/(int(x1)-int(x0)))))
        if abs(angle)<3:angles.append(angle)
    angle=float(np.median(angles)) if len(angles)>=4 else 0
    if .35<abs(angle)<3:return image.rotate(angle,resample=Image.Resampling.BICUBIC,expand=False,fillcolor='white'),angle
    return image,0

source, destination = sys.argv[1:3]
folder = pathlib.Path(destination)
clock = time.perf_counter if os.getenv('OCR_PROFILE') == '1' else lambda: 0
timings = dict(pdfInspectionMs=0, pdfRasterMs=0, skewMs=0, previewEncodeAndWriteMs=0)
started = clock()
pages = []
with pdfium.PdfDocument(source) as pdf:
    page_count = len(pdf)
    if page_count == 0:
        raise ValueError('The PDF has no pages.')
    if page_count > 30:
        raise ValueError('Please upload a PDF with 30 pages or fewer.')
    timings['pdfInspectionMs'] += (clock()-started)*1000
    for index in range(page_count):
        with ExitStack() as resources:
            started = clock()
            page = resources.enter_context(closing(pdf[index]))
            width, height = page.get_size()
            timings['pdfInspectionMs'] += (clock()-started)*1000
            started = clock()
            scale = min(4.0, 3300 / max(width, height))
            bitmap = resources.enter_context(closing(page.render(scale=scale)))
            original = resources.enter_context(bitmap.to_pil())
            timings['pdfRasterMs'] += (clock()-started)*1000
            started = clock()
            image, rotation = straighten(original)
            if image is not original:
                resources.enter_context(image)
            timings['skewMs'] += (clock()-started)*1000
            started = clock()
            image.save(folder / f'page-{index + 1}.png')
            timings['previewEncodeAndWriteMs'] += (clock()-started)*1000
            started = clock()
            with closing(page.get_textpage()) as textpage:
                text = textpage.get_text_range()
            timings['pdfInspectionMs'] += (clock()-started)*1000
            pages.append({'number': index + 1, 'width': image.width, 'height': image.height, 'embeddedText': text,'rotationDegrees':rotation})
(folder / 'pages.json').write_text(json.dumps(pages), encoding='utf-8')
if os.getenv('OCR_PROFILE') == '1':
    print('OCR_CHILD_TIMING:'+json.dumps(timings), flush=True)
