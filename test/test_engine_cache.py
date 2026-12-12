import os
import pathlib
import sys
import unittest
import tempfile
from unittest.mock import patch, MagicMock
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'ocr'))
import engine_cache
from rapid_profile import attach


class EngineCacheTests(unittest.TestCase):
    def setUp(self):
        self.budget = patch.object(engine_cache, 'cpu_budget', return_value=8)
        self.budget.start()

    def tearDown(self):
        self.budget.stop()
        engine_cache._engines.clear()

    def test_idle_sessions_do_not_spin_while_other_readers_work(self):
        options = engine_cache.bounded_session_options({'intra_op_num_threads': 1, 'inter_op_num_threads': 1})
        self.assertEqual(options.get_session_config_entry('session.intra_op.allow_spinning'), '0')
        self.assertEqual(options.get_session_config_entry('session.inter_op.allow_spinning'), '0')

    def test_quota_caps_requested_threads(self):
        with patch.object(engine_cache, 'cpu_budget', return_value=2), patch.dict(os.environ, {'OCR_JOB_CONCURRENCY':'1'}), patch.object(engine_cache, 'RapidOCR') as factory:
            engine_cache.get_engine('crop', intra_op_num_threads=16)
            self.assertEqual(factory.call_args.kwargs['intra_op_num_threads'], 1)
            self.assertEqual(factory.call_args.kwargs['inter_op_num_threads'], 1)

    def test_default_retains_fresh_engine_behavior(self):
        with patch.dict(os.environ, {'OCR_ENGINE_CACHE': '0'}), patch.object(engine_cache, 'RapidOCR', side_effect=lambda **kw: object()) as factory:
            a, warm_a = engine_cache.get_engine('page', intra_op_num_threads=2)
            b, warm_b = engine_cache.get_engine('page', intra_op_num_threads=2)
        self.assertIsNot(a, b)
        self.assertFalse(warm_a or warm_b)
        self.assertEqual(factory.call_count, 2)

    def test_only_same_role_and_settings_share_models(self):
        with patch.dict(os.environ, {'OCR_ENGINE_CACHE': '1'}), patch.object(engine_cache, 'RapidOCR', side_effect=lambda **kw: object()) as factory:
            a, cold = engine_cache.get_engine('page', intra_op_num_threads=2)
            b, warm = engine_cache.get_engine('page', intra_op_num_threads=2)
            c, _ = engine_cache.get_engine('crop', intra_op_num_threads=2)
            d, _ = engine_cache.get_engine('page', intra_op_num_threads=1)
        self.assertFalse(cold)
        self.assertTrue(warm)
        self.assertIs(a, b)
        self.assertIsNot(a, c)
        self.assertIsNot(a, d)
        self.assertEqual(factory.call_count, 3)

    def test_reused_engine_profiling_does_not_accumulate_wrappers(self):
        engine = MagicMock()
        engine._qa_profile_originals = []
        first = {}
        attach(engine, 'test', first)
        engine.text_rec.session.session.run()
        snapshot = dict(first)
        second = {}
        attach(engine, 'test', second)
        engine.text_rec.session.session.run()
        self.assertEqual(first, snapshot)
        self.assertEqual(second['testRecOrtCalls'], 1)

class CpuBudgetTests(unittest.TestCase):
    def test_cgroup_v2_fractional_quota_does_not_use_host_cores(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(os, 'cpu_count', return_value=64):
            root=pathlib.Path(tmp)
            (root/'cpu.max').write_text('50000 100000')
            self.assertEqual(engine_cache.cpu_budget(root), 1)

    def test_cgroup_v1_quota(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(os, 'cpu_count', return_value=64):
            root=pathlib.Path(tmp)
            (root/'cpu').mkdir()
            (root/'cpu/cpu.cfs_quota_us').write_text('200000')
            (root/'cpu/cpu.cfs_period_us').write_text('100000')
            self.assertLessEqual(engine_cache.cpu_budget(root), 2)

if __name__ == '__main__':
    unittest.main()
