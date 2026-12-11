"""Hold the next field until Node publishes the current three-reader comparison."""
import time


def wait_for_comparison(folder, page, index, timeout=600):
    if type(page) is not int or page < 1 or type(index) is not int or index < 0:
        raise ValueError('Invalid field completion gate')
    gate = folder / f'field-complete-{page}-{index}.json'
    deadline = time.monotonic() + timeout
    while not gate.exists():
        if time.monotonic() >= deadline:
            raise TimeoutError('Field comparison did not finish')
        time.sleep(0.025)
    gate.unlink()
