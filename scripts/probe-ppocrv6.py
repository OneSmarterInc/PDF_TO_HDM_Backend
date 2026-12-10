"""QA-only recognizer comparison on identical RapidOCR text crops."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from time import perf_counter, process_time

import cv2
from rapidocr_onnxruntime import RapidOCR
from rapidocr_onnxruntime.ch_ppocr_rec import TextRecognizer
from rapidocr_onnxruntime.main import DEFAULT_CFG_PATH
from rapidocr_onnxruntime.utils import read_yaml


ROOT = Path(__file__).resolve().parents[1]
TMP = ROOT / 'tmp'
MODELS = TMP / 'ppocrv6-tiny-qa'
REVISION = '2612ab37152ae0a677521bae4e1e3d4fb4cf7c30'
MODEL_SHA256 = '9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6'
FIXTURES = ['legacy-A-digital', 'legacy-B-scan', 'legacy-B-skew']


def hash_file(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def crops_for(engine, fixture, folder):
    subprocess.run([sys.executable, str(ROOT/'ocr'/'render_pdf.py'), str(fixture), str(folder)],
                   check=True, env={**os.environ, 'OCR_PROFILE': '0', 'OCR_LIMIT_OPENCV_THREADS': '0'})
    image, _, _ = engine.preprocess(engine.load_img(str(folder/'page-1.png')))
    image, _ = engine.maybe_add_letterbox(image, {})
    boxes, _ = engine.auto_text_det(image)
    assert boxes is not None and len(boxes), 'No text crops for comparison'
    crops, _, _ = engine.text_cls(engine.get_crop_img_list(image, boxes))
    return crops


class MeasuredRecognizer:
    def __init__(self, config):
        init = perf_counter()
        self.recognizer = TextRecognizer(config)
        self.init_ms = (perf_counter() - init) * 1000
        session = self.recognizer.session.session
        run = session.run
        labels = len(self.recognizer.postprocess_op.character)

        def measure(*args, **kwargs):
            started = perf_counter()
            output = run(*args, **kwargs)
            self.ort_ms += (perf_counter() - started) * 1000
            assert output[0].shape[-1] == labels, 'Recognition output does not match the dictionary'
            return output

        session.run = measure

    def read(self, crops):
        self.ort_ms = 0
        start, cpu = perf_counter(), process_time()
        result, _ = self.recognizer(crops)
        return [line[0] for line in result], dict(wallMs=(perf_counter()-start)*1000,
                                                cpuMs=(process_time()-cpu)*1000, ortMs=self.ort_ms)


def main():
    assert hash_file(MODELS/'inference.onnx') == MODEL_SHA256, 'Unexpected model SHA256'
    cv2.setNumThreads(1)
    config = read_yaml(DEFAULT_CFG_PATH)['Rec']
    config.update(model_path=str(DEFAULT_CFG_PATH.parent/config['model_path']),
                  intra_op_num_threads=4, inter_op_num_threads=1)
    official = read_yaml(MODELS/'inference.yml')
    shapes = [op['RecResizeImg']['image_shape'] for op in official['PreProcess']['transform_ops']
              if 'RecResizeImg' in op]
    assert official['PostProcess']['name'] == 'CTCLabelDecode' and shapes == [config['rec_img_shape']]
    report = dict(revision=REVISION, candidateSha256=MODEL_SHA256,
                  baselineSha256=hash_file(Path(config['model_path'])),
                  candidateConfigSha256=hash_file(MODELS/'inference.yml'),
                  scope='Identical crops; recognizer only; text agreement, not ground-truth accuracy',
                  ortThreads={'intra': 4, 'inter': 1}, batchSize=config['rec_batch_num'], trials=[])
    with tempfile.TemporaryDirectory(prefix='ppocrv6-probe-', dir=TMP) as scratch:
        folder = Path(scratch)
        dictionary = folder/'characters.txt'
        dictionary.write_text('\n'.join(official['PostProcess']['character_dict'])+'\n', encoding='utf-8')
        comparison = {**config, 'model_path': str(MODELS/'inference.onnx'), 'rec_keys_path': str(dictionary)}
        detector = RapidOCR(intra_op_num_threads=4, inter_op_num_threads=1,
                            det_limit_side_len=1200, max_side_len=3300)
        recognizers = [MeasuredRecognizer(config), MeasuredRecognizer(comparison)]
        report['modelInitMs'] = [rec.init_ms for rec in recognizers]
        for index, name in enumerate(FIXTURES):
            fixture = ROOT/'test'/'fixtures'/f'{name}.pdf'
            crops = crops_for(detector, fixture, folder)
            for repeat in range(2):
                order = [0, 1] if (repeat + index) % 2 == 0 else [1, 0]
                reads = {model: recognizers[model].read(crops) for model in order}
                baseline, candidate = reads[0][0], reads[1][0]
                assert len(baseline) == len(candidate) == len(crops)
                report['trials'].append(dict(fixture=name, fixtureSha256=hash_file(fixture),
                                             repeat=repeat+1, crops=len(crops),
                                             modelsWarm=bool(index or repeat), firstModel=order[0],
                                             exactMatches=sum(x == y for x, y in zip(baseline, candidate)),
                                             rapidocrV4=reads[0][1], ppocrV6Tiny=reads[1][1]))
                (TMP/'ppocrv6-recognizer-probe.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    print('Completed isolated recognizer comparison')


if __name__ == '__main__':
    main()
