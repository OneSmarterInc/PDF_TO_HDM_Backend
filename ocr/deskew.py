import cv2
import numpy as np
from PIL import Image


def clearly_straight(gray):
    """Accept only abundant, near-horizontal rules; ambiguous pages use full OCR-size analysis."""
    height, width = gray.shape
    scale = min(1.0, 1200 / max(height, width))
    small = cv2.resize(gray, (round(width * scale), round(height * scale)), interpolation=cv2.INTER_AREA) if scale < 1 else gray
    lines = cv2.HoughLinesP(cv2.Canny(small, 80, 180), 1, np.pi / 180,
                            threshold=60, minLineLength=small.shape[1] * .35, maxLineGap=8)
    candidates = []
    for x0, y0, x1, y1 in (lines.reshape(-1, 4) if lines is not None else []):
        if x1 == x0:
            continue
        angle = float(np.degrees(np.arctan((int(y1) - int(y0)) / (int(x1) - int(x0)))))
        if abs(angle) < 3:
            candidates.append((angle, (int(y0) + int(y1)) / 2))
    # A wide safety margin from the original 0.35-degree rotation threshold.
    # Require rules across the page, not duplicate detections of one header.
    magnitudes = [abs(angle) for angle, _ in candidates]
    if len(candidates) < 12 or max(magnitudes) > .3 or np.percentile(magnitudes, 95) > .1:
        return False
    bands = {min(3, int(y * 4 / small.shape[0])) for angle, y in candidates if abs(angle) <= .1}
    return len(bands) >= 3


def straighten(image):
    gray = np.array(image.convert('L'))
    if clearly_straight(gray):
        return image, 0, 'straight-fast-path'
    lines = cv2.HoughLinesP(cv2.Canny(gray, 80, 180), 1, np.pi / 1800,
                            threshold=100, minLineLength=gray.shape[1] * .35, maxLineGap=20)
    angles = []
    for x0, y0, x1, y1 in (lines.reshape(-1, 4) if lines is not None else []):
        if x1 == x0:
            continue
        angle = float(np.degrees(np.arctan((int(y1) - int(y0)) / (int(x1) - int(x0)))))
        if abs(angle) < 3:
            angles.append(angle)
    angle = float(np.median(angles)) if len(angles) >= 4 else 0
    if .35 < abs(angle) < 3:
        return image.rotate(angle, resample=Image.Resampling.BICUBIC, expand=False, fillcolor='white'), angle, 'full-resolution'
    return image, 0, 'full-resolution'
