import os
import pathlib
import sys
import unittest
from unittest.mock import patch, MagicMock
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'ocr'))
import engine_cache
from rapid_profile import attach


class EngineCacheTests(unittest.TestCase):
    def tearDown(self):
        engine_cache._engines.clear()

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

if __name__ == '__main__':
    unittest.main()
