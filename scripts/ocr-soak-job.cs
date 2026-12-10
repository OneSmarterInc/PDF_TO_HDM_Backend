using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public sealed class OcrSoakPowerRequest : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct ReasonContext
    {
        public uint Version, Flags;
        public IntPtr Reason;
        public uint ReasonId, StringCount;
        public IntPtr ReasonStrings;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr PowerCreateRequest(ref ReasonContext context);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool PowerSetRequest(IntPtr request, int type);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool PowerClearRequest(IntPtr request, int type);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    private const int SystemRequired = 1;
    private IntPtr handle;

    public OcrSoakPowerRequest()
    {
        IntPtr reason = Marshal.StringToHGlobalUni("OCR parity benchmark");
        try
        {
            var context = new ReasonContext { Flags = 1, Reason = reason };
            handle = PowerCreateRequest(ref context);
            if (handle == new IntPtr(-1)) throw new Win32Exception();
            if (!PowerSetRequest(handle, SystemRequired))
            {
                var error = new Win32Exception();
                CloseHandle(handle);
                handle = IntPtr.Zero;
                throw error;
            }
        }
        finally { Marshal.FreeHGlobal(reason); }
    }

    public void Dispose()
    {
        if (handle == IntPtr.Zero) return;
        PowerClearRequest(handle, SystemRequired);
        CloseHandle(handle);
        handle = IntPtr.Zero;
    }
}

// Limit and sample the benchmark processes. PostgreSQL and the sampler stay outside the job.
public sealed class OcrSoakJob : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobMemory
    {
        public ulong Current, Peak;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetLogicalProcessorInformation(IntPtr info, ref uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessAffinityMask(IntPtr process, out UIntPtr mask, out UIntPtr systemMask);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    private IntPtr handle;
    public ulong Affinity { get; private set; }
    public const ulong LimitBytes = 8UL * 1024 * 1024 * 1024;

    private static ulong TwoDistinctCores()
    {
        if (IntPtr.Size != 8) throw new PlatformNotSupportedException("Requires 64-bit Windows");
        UIntPtr available, ignored;
        if (!GetProcessAffinityMask(GetCurrentProcess(), out available, out ignored)) throw new Win32Exception();
        uint length = 0;
        GetLogicalProcessorInformation(IntPtr.Zero, ref length);
        IntPtr topology = Marshal.AllocHGlobal((int)length);
        try
        {
            if (!GetLogicalProcessorInformation(topology, ref length)) throw new Win32Exception();
            ulong selected = 0;
            const int recordSize = 32;
            for (int offset = 0; offset < length; offset += recordSize)
            {
                if (Marshal.ReadInt32(topology, offset + 8) != 0) continue;
                ulong mask = unchecked((ulong)Marshal.ReadInt64(topology, offset)) & available.ToUInt64();
                if (mask == 0) continue;
                ulong logicalCpu = mask & unchecked(0UL - mask);
                if (selected != 0) return selected | logicalCpu;
                selected = logicalCpu;
            }
            throw new InvalidOperationException("Two distinct available CPU cores are required");
        }
        finally { Marshal.FreeHGlobal(topology); }
    }

    public OcrSoakJob(string name)
    {
        Affinity = TwoDistinctCores();
        handle = CreateJobObject(IntPtr.Zero, name);
        if (handle == IntPtr.Zero) throw new Win32Exception();
        try
        {
            var limits = new ExtendedLimits {
                Basic = new BasicLimits { Flags = 0x10 | 0x200 | 0x2000, Affinity = new UIntPtr(Affinity) },
                JobMemory = new UIntPtr(LimitBytes)
            };
            if (!SetInformationJobObject(handle, 9, ref limits, (uint)Marshal.SizeOf<ExtendedLimits>()))
                throw new Win32Exception();
        }
        catch { Dispose(); throw; }
    }

    private T Query<T>(int kind) where T : struct
    {
        int length = Marshal.SizeOf<T>();
        IntPtr data = Marshal.AllocHGlobal(length);
        try
        {
            if (!QueryInformationJobObject(handle, kind, data, (uint)length, IntPtr.Zero))
                throw new Win32Exception();
            return Marshal.PtrToStructure<T>(data);
        }
        finally { Marshal.FreeHGlobal(data); }
    }

    public ulong[] Sample()
    {
        var memory = Query<JobMemory>(28);
        var accounting = Query<Accounting>(1);
        return new ulong[] { memory.Current, memory.Peak,
            (ulong)(accounting.UserTime + accounting.KernelTime) / 10000, accounting.ActiveProcesses };
    }

    public void Dispose()
    {
        if (handle != IntPtr.Zero) { CloseHandle(handle); handle = IntPtr.Zero; }
    }
}
