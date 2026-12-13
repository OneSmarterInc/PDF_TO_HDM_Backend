"""Bounded-memory page reading for small hosts. Enabled with OCR_LOW_MEMORY=1.

The text detector needs about 180 MB per megapixel. A 3300 px page is 9 MP,
so one call needs about 1.5 GB. Here the detector reads the page in
overlapping horizontal bands at the SAME resolution, so its peak memory is
set by the band size, not by the page size. Recognition is unchanged.
"""
import os

import numpy as np

OVERLAP = 128  # Pixels. A text line up to this height is whole in at least one band.


def enabled():
    return os.getenv('OCR_LOW_MEMORY') == '1'


def crop_detector_settings():
    """Detector short side for field crops (default 384 px; the engine default is 736). 0 keeps the crop size."""
    if not enabled():
        return {}
    side = int(os.getenv('OCR_CROP_DET_SIDE', '384'))
    return {'det_limit_type': 'min', 'det_limit_side_len': side} if side > 0 else {'det_limit_type': 'max'}


def band_height(width):
    pixels = int(os.getenv('OCR_PAGE_DET_BAND_PIXELS', '1100000'))
    return max(2 * OVERLAP + 64, pixels // max(1, width) // 32 * 32)


def bands(height, width):
    """Return (top, bottom) rows. Neighbours share OVERLAP rows."""
    size = band_height(width)
    if height <= size:
        return [(0, height)]
    tops = list(range(0, height - size, size - OVERLAP)) + [height - size]
    return [(top, top + size) for top in tops]


def release_free_memory():
    """Return freed heap pages to the system between pages (glibc only)."""
    try:
        import ctypes
        ctypes.CDLL('libc.so.6').malloc_trim(0)
    except (OSError, AttributeError):
        pass


def detect_boxes(detector, image):
    """Text boxes for a full page, found band by band at the page's own scale."""
    height, width = image.shape[:2]
    limit = detector.limit_side_len
    candidates = []  # (distance from a cut edge, band index, box)
    try:
        for index, (top, bottom) in enumerate(bands(height, width)):
            # Never let the detector enlarge a band: keep the page's own scale.
            detector.limit_side_len = min(limit, bottom - top)
            found, _ = detector(image[top:bottom])
            for box in found if found is not None else []:
                box = box.copy()
                box[:, 1] += top
                first, last = float(box[:, 1].min()), float(box[:, 1].max())
                # A cut edge is a band edge inside the page. The page edge is not a cut.
                margin = min(first - top if top > 0 else height, bottom - last if bottom < height else height)
                candidates.append((margin, index, box))
    finally:
        detector.limit_side_len = limit
    # Two neighbouring bands see the overlap rows. Keep the copy that is farther
    # from a cut edge. A box that only one band found is always kept.
    kept = []
    for margin, index, box in sorted(candidates, key=lambda item: -item[0]):
        x0, y0, x1, y1 = box[:, 0].min(), box[:, 1].min(), box[:, 0].max(), box[:, 1].max()
        area = max(1.0, float((x1 - x0) * (y1 - y0)))
        duplicate = False
        for other_index, (a0, b0, a1, b1), other_area, _ in kept:
            if other_index == index:
                continue
            shared = max(0.0, float(min(x1, a1) - max(x0, a0))) * max(0.0, float(min(y1, b1) - max(y0, b0)))
            if shared > .5 * min(area, other_area):
                duplicate = True
                break
        if not duplicate:
            kept.append((index, (x0, y0, x1, y1), area, box))
    return [item[3] for item in kept]


def read_page(engine, image_path):
    """Same output shape as engine(image_path) for a full page."""
    image = engine.load_img(str(image_path))
    height, width = image.shape[:2]
    detector = engine.text_det
    if (max(height, width) > engine.max_side_len or min(height, width) < engine.min_side_len
            or detector.limit_type != 'min' or min(height, width) < detector.limit_side_len):
        return engine(image)  # Pages the engine would rescale keep the original path.
    boxes = detect_boxes(detector, image)
    if not boxes:
        return None, None
    boxes = engine.sorted_boxes(np.array(boxes))
    lines = engine.get_crop_img_list(image, boxes)
    classes = None
    if engine.use_cls:
        lines, classes, _ = engine.text_cls(lines)
    readings, _ = engine.text_rec(lines, False)
    result = engine.get_final_res(boxes, classes, readings, 0, 0, 0)
    del image, lines
    release_free_memory()
    return result
