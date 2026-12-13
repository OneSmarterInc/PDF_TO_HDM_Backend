"""Process-local model reuse; never cache document images or OCR results."""
import os
import pathlib
from rapidocr_onnxruntime import RapidOCR
from rapidocr_onnxruntime.utils import OrtInferSession

# RapidOCR 1.4.4 has no public SessionOptions hook. Keep this adapter scoped to
# its pinned session factory; all models, preprocessing and math remain intact.
_session_options = OrtInferSession._init_sess_opts


def bounded_session_options(config):
    options = _session_options(config)
    options.add_session_config_entry('session.intra_op.allow_spinning', '0')
    options.add_session_config_entry('session.inter_op.allow_spinning', '0')
    return options


OrtInferSession._init_sess_opts = staticmethod(bounded_session_options)

_engines = {}


def cpu_budget(root=pathlib.Path('/sys/fs/cgroup')):
    """Respect container CPU quota, not the host's advertised core count."""
    capacity = os.cpu_count() or 1
    if hasattr(os, 'sched_getaffinity'):
        try:
            capacity = min(capacity, len(os.sched_getaffinity(0)))
        except OSError:
            pass
    try:
        quota, period = (root / 'cpu.max').read_text().split()
        if quota != 'max':
            capacity = min(capacity, max(1, int(quota) // int(period)))
    except (OSError, ValueError, ZeroDivisionError):
        for folder in (root / 'cpu', root / 'cpu,cpuacct'):
            try:
                quota = int((folder / 'cpu.cfs_quota_us').read_text())
                period = int((folder / 'cpu.cfs_period_us').read_text())
                if quota > 0:
                    capacity = min(capacity, max(1, quota // period))
            except (OSError, ValueError, ZeroDivisionError):
                continue
    return max(1, capacity)


def get_engine(role, **settings):
    # Page/crop processes share the task's CPU allocation. ONNX must not create
    # a host-sized thread pool when a requested count exceeds container limits.
    lanes = max(1, int(os.getenv('OCR_JOB_CONCURRENCY', '1')))
    # Page and crop OCR normally overlap, so each takes half of the CPU budget.
    # With OCR_LOW_MEMORY=1 the worker runs one OCR stage at a time.
    sharing = 1 if os.getenv('OCR_LOW_MEMORY') == '1' else 2
    budget = max(1, cpu_budget() // (sharing * lanes))
    settings['intra_op_num_threads'] = max(1, min(settings.get('intra_op_num_threads', budget), budget))
    settings['inter_op_num_threads'] = 1
    key = (role, tuple(sorted(settings.items())))
    persistent = os.getenv('OCR_ENGINE_CACHE') == '1'
    if persistent and key in _engines:
        return _engines[key], True
    engine = RapidOCR(**settings)
    if persistent:
        _engines[key] = engine
    return engine, False
