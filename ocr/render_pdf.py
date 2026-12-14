import hashlib
import sys, json, pathlib, os, time, re
from contextlib import ExitStack, closing
import pypdfium2 as pdfium
import cv2
from deskew import straighten

if os.getenv('OCR_LIMIT_OPENCV_THREADS', '1') == '1':
    cv2.setNumThreads(1)

source, destination = sys.argv[1:3]
folder = pathlib.Path(destination)
clock = time.perf_counter if os.getenv('OCR_PROFILE') == '1' else lambda: 0
timings = dict(pdfInspectionMs=0, pdfRasterMs=0, skewMs=0, previewEncodeAndWriteMs=0, skewFastPathCalls=0, skewFullResolutionCalls=0)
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
            image, rotation, deskew_method = straighten(original)
            timings['skewFastPathCalls' if deskew_method == 'straight-fast-path' else 'skewFullResolutionCalls'] += 1
            if image is not original:
                resources.enter_context(image)
            timings['skewMs'] += (clock()-started)*1000
            started = clock()
            image.save(folder / f'page-{index + 1}.png')
            timings['previewEncodeAndWriteMs'] += (clock()-started)*1000
            started = clock()
            with closing(page.get_textpage()) as textpage:
                text = textpage.get_text_range()
                # PDF text is used only to locate printed headings. All published
                # values still come from three independent image readers.
                layout_tokens = []
                value_tokens = []
                if not rotation:
                    word=[]; boxes=[]
                    def flush_word():
                        if word and boxes:
                            value_tokens.append({'text': ''.join(word), 'confidence': 100,
                                'bbox': {'x0': min(b[0] for b in boxes)*image.width/width,
                                         'x1': max(b[2] for b in boxes)*image.width/width,
                                         'y0': (height-max(b[3] for b in boxes))*image.height/height,
                                         'y1': (height-min(b[1] for b in boxes))*image.height/height}})
                        word.clear(); boxes.clear()
                    for char_index in range(textpage.count_chars()):
                        char=textpage.get_text_range(char_index,1)
                        if not char or char.isspace():
                            flush_word(); continue
                        rect=textpage.get_charbox(char_index)
                        if rect[3]-rect[1]>height*.03:
                            flush_word(); continue
                        if boxes and (abs(rect[1]-boxes[-1][1])>height*.004 or rect[0]<boxes[-1][0]):
                            flush_word()
                        word.append(char); boxes.append(rect)
                    flush_word()
                    for rect_index in range(textpage.count_rects()):
                        left, bottom, right, top = textpage.get_rect(rect_index)
                        if top-bottom > height*.03:
                            continue
                        label = textpage.get_text_bounded(left, bottom, right, top).strip().splitlines()
                        label = label[0] if label else ''
                        key = re.sub('[^A-Z0-9]', '', label.upper())
                        if key.startswith(('2PATIENT', '4INSURED', '25FEDERAL')):
                            layout_tokens.append({'text': label, 'confidence': 100,
                                'bbox': {'x0': left * image.width / width,
                                         'x1': right * image.width / width,
                                         'y0': (height-top) * image.height / height,
                                         'y1': (height-bottom) * image.height / height}})
            timings['pdfInspectionMs'] += (clock()-started)*1000
            # Reference: test/fixtures/legacy-blank.pdf, page 1. Require an exact
            # text and raster match. Any annotations or different render fall back to normal verification.
            known_blank = (
                (bitmap.width, bitmap.height, bitmap.stride) == (2750, 3300, 8250)
                and len(text) == 4858
                and hashlib.sha256(text.encode()).hexdigest() == '913945b44c4f956694704f647d1535edc63c0e79979714153bad2830d6fef94f'
                and pdfium.raw.FPDFPage_GetAnnotCount(page) == 0
                and hashlib.sha256(bitmap.buffer).hexdigest() == '85177bb129ecf0a584a4fc415eeb30b6edd26d44addcf388743a48d18f49a429'
            )
            pages.append({'knownBlank': known_blank, 'number': index + 1, 'width': image.width, 'height': image.height, 'embeddedText': text,'rotationDegrees':rotation,'deskewMethod':deskew_method,'layoutTokens':layout_tokens,'layoutValueTokens':value_tokens})
(folder / 'pages.json').write_text(json.dumps(pages), encoding='utf-8')
if os.getenv('OCR_PROFILE') == '1':
    print('OCR_CHILD_TIMING:'+json.dumps(timings), flush=True)
