"""Process-local model reuse; never cache document images or OCR results."""
import os
from rapidocr_onnxruntime import RapidOCR

_engines = {}


def get_engine(role, **settings):
    key = (role, tuple(sorted(settings.items())))
    persistent = os.getenv('OCR_ENGINE_CACHE') == '1'
    if persistent and key in _engines:
        return _engines[key], True
    engine = RapidOCR(**settings)
    if persistent:
        _engines[key] = engine
    return engine, False
