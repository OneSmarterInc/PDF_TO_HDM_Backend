import pathlib
import sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'ocr'))
import persistent_worker
persistent_worker.ROOT = pathlib.Path(__file__).resolve().parent
persistent_worker.SCRIPTS = {'page': 'python-pool-task.py'}
sys.exit(persistent_worker.main())
