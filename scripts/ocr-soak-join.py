"""Join a Windows benchmark job before starting the portal or model."""
import ctypes
import os
import runpy
import subprocess
import sys
from ctypes import wintypes


def main():
    name = os.environ['OCR_SOAK_JOB']
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenJobObjectW.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.OpenJobObjectW.restype = wintypes.HANDLE
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
    kernel.IsProcessInJob.argtypes = (wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL))
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.GetProcessAffinityMask.argtypes = (wintypes.HANDLE, ctypes.POINTER(ctypes.c_size_t),
                                              ctypes.POINTER(ctypes.c_size_t))
    job = kernel.OpenJobObjectW(5, False, name)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    process = kernel.GetCurrentProcess()
    try:
        already_joined = wintypes.BOOL()
        if not kernel.IsProcessInJob(process, job, ctypes.byref(already_joined)):
            raise ctypes.WinError(ctypes.get_last_error())
        if not already_joined.value and not kernel.AssignProcessToJobObject(job, process):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        kernel.CloseHandle(job)
    affinity, system = ctypes.c_size_t(), ctypes.c_size_t()
    if not kernel.GetProcessAffinityMask(process, ctypes.byref(affinity), ctypes.byref(system)):
        raise ctypes.WinError(ctypes.get_last_error())
    if affinity.value != int(os.environ['OCR_SOAK_CPU_MASK']) or affinity.value.bit_count() != 2:
        raise RuntimeError(f'Unexpected CPU affinity {affinity.value:#x}')
    print(f'OCR_SOAK_JOIN pid={os.getpid()} affinity={affinity.value:#x}', file=sys.stderr, flush=True)
    args = sys.argv[1:]
    if args[0] == '--exec':
        return subprocess.call(args[1:])
    sys.argv = args
    sys.path.insert(0, os.path.dirname(os.path.abspath(args[0])))
    runpy.run_path(args[0], run_name='__main__')
    return 0


if __name__ == '__main__':
    sys.exit(main())
