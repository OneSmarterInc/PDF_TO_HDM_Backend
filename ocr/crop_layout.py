"""Conservative one-line shortcut for known single-line form cells."""
import numpy as np


def single_line_crop(image):
    # Ignore horizontal form rules only while locating the ink band. Return
    # original pixels. Multiple bands/ambiguous cells retain neural detection.
    ink = image < 160
    if image.shape[1] < 20:
        return None
    rows = np.count_nonzero(ink, axis=1)
    occupied = np.flatnonzero((rows > 1) & (rows < image.shape[1] * .85))
    if not len(occupied):
        return None
    if np.any(np.diff(occupied) > 3):
        return None
    first, last = int(occupied[0]), int(occupied[-1])
    if last-first < 5:
        return None
    return image[max(0, first-3):min(image.shape[0], last+4)]
