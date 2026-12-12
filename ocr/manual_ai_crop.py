"""Crop only the server-selected field; never load OCR models."""
import json
import math
import sys
from PIL import Image

def crop(source, target, box, width, height):
    if width <= 0 or height <= 0 or not all(math.isfinite(n) for n in box):
        raise ValueError('Invalid field geometry')
    with Image.open(source) as image:
        x0, y0, x1, y1 = box
        if not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height):
            raise ValueError('Field outside page')
        region = (math.floor(x0 * image.width / width), math.floor(y0 * image.height / height),
                  math.ceil(x1 * image.width / width), math.ceil(y1 * image.height / height))
        image.crop(region).convert('RGB').save(target)

if __name__ == '__main__':
    config = json.loads(sys.argv[3])
    crop(sys.argv[1], sys.argv[2], config['box'], config['width'], config['height'])
