"""QA wall-clock probes around the installed RapidOCR and ONNX call boundaries."""

from time import perf_counter


def attach(engine, prefix, timings):
    """Measure disjoint calls without changing arguments, outputs or models."""
    # A persistent engine must not accumulate wrappers or previous-job counters.
    for owner, name, original in getattr(engine, '_qa_profile_originals', []):
        setattr(owner, name, original)
    originals = []
    engine._qa_profile_originals = originals
    def wrap(call, stage, count=False):
        key = prefix + stage
        timings.setdefault(key + "Ms", 0)
        if count:
            timings.setdefault(key + "Calls", 0)

        def timed(*args, **kwargs):
            started = perf_counter()
            try:
                return call(*args, **kwargs)
            finally:
                timings[key + "Ms"] += (perf_counter() - started) * 1000
                if count:
                    timings[key + "Calls"] += 1
        return timed

    def hook(owner, name, stage, count=False):
        original = getattr(owner, name)
        originals.append((owner, name, original))
        setattr(owner, name, wrap(original, stage, count))

    detector, classifier, recognizer = engine.text_det, engine.text_cls, engine.text_rec
    hook(detector.infer.session, "run", "DetOrt", True)
    hook(classifier.infer.session, "run", "ClsOrt", True)
    hook(recognizer.session.session, "run", "RecOrt", True)
    hook(engine, "load_img", "ImageLoad")
    hook(engine, "preprocess", "ImagePrep")
    hook(engine, "maybe_add_letterbox", "ImagePrep")
    hook(engine, "get_crop_img_list", "ImagePrep")
    hook(classifier, "resize_norm_img", "ImagePrep")
    hook(recognizer, "resize_norm_img", "ImagePrep")
    make_preprocessor = detector.get_preprocess

    def timed_preprocessor(*args, **kwargs):
        return wrap(make_preprocessor(*args, **kwargs), "ImagePrep")

    originals.append((detector, 'get_preprocess', make_preprocessor))
    detector.get_preprocess = timed_preprocessor
    for component in (detector, classifier, recognizer):
        hook(component, "postprocess_op", "Postprocess")
    hook(detector, "filter_tag_det_res", "Postprocess")
    hook(engine, "sorted_boxes", "Postprocess")
    hook(engine, "_get_origin_points", "Postprocess")
    hook(engine, "get_final_res", "Postprocess")
