import os
import sys
import time
counter = globals().get('counter', 0) + 1
print(f'{os.getpid()}:{sys.argv[1]}:{counter}', flush=True)
time.sleep(float(sys.argv[2]))
