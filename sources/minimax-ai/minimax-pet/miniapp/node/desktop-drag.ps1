$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class MiniMaxPetDrag {
    private static int moving;
    private static int cancellation;
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry32 {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out Rect rectangle);
    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y, int width, int height, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32First(IntPtr snapshot, ref ProcessEntry32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry32 entry);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("winmm.dll")]
    private static extern uint timeBeginPeriod(uint period);
    [DllImport("winmm.dll")]
    private static extern uint timeEndPeriod(uint period);

    public static void Stop() {
        Interlocked.Increment(ref cancellation);
    }

    private static HashSet<uint> GetAncestorProcessIds() {
        Dictionary<uint, uint> parents = new Dictionary<uint, uint>();
        IntPtr snapshot = CreateToolhelp32Snapshot(0x00000002, 0); // TH32CS_SNAPPROCESS
        if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1)) return null;
        try {
            ProcessEntry32 entry = new ProcessEntry32();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry32));
            if (Process32First(snapshot, ref entry)) {
                do {
                    parents[entry.th32ProcessID] = entry.th32ParentProcessID;
                } while (Process32Next(snapshot, ref entry));
            }
        } finally {
            CloseHandle(snapshot);
        }
        HashSet<uint> ancestors = new HashSet<uint>();
        uint current;
        DateTime childStart;
        try {
            using (Process self = Process.GetCurrentProcess()) {
                current = (uint)self.Id;
                childStart = self.StartTime;
            }
        } catch {
            return null;
        }
        for (int depth = 0; depth < 16; depth++) {
            uint parent;
            if (!parents.TryGetValue(current, out parent) || parent == 0 || !ancestors.Add(parent)) break;
            try {
                using (Process parentProcess = Process.GetProcessById((int)parent)) {
                    DateTime parentStart = parentProcess.StartTime;
                    if (parentStart > childStart) {
                        ancestors.Remove(parent);
                        break;
                    }
                    childStart = parentStart;
                }
            } catch {
                ancestors.Remove(parent);
                break;
            }
            current = parent;
        }
        return ancestors;
    }

    private static IntPtr FindPetWindow() {
        HashSet<uint> ancestors = GetAncestorProcessIds();
        if (ancestors == null || ancestors.Count == 0) return IntPtr.Zero;
        IntPtr matched = IntPtr.Zero;
        IntPtr cursor = IntPtr.Zero;
        while ((cursor = FindWindowEx(IntPtr.Zero, cursor, "Chrome_WidgetWin_1", "MiniMax Pet")) != IntPtr.Zero) {
            if (!IsWindowVisible(cursor)) continue;
            uint owner;
            GetWindowThreadProcessId(cursor, out owner);
            if (owner == 0 || !ancestors.Contains(owner)) continue;
            if (matched != IntPtr.Zero) return IntPtr.Zero;
            matched = cursor;
        }
        return matched;
    }

    public static bool Start(int dx, int dy) {
        IntPtr window = FindPetWindow();
        if (window == IntPtr.Zero) return false;
        int primary = GetSystemMetrics(23) != 0 ? 2 : 1; // SM_SWAPBUTTON
        if (GetAsyncKeyState(primary) >= 0) return false;

        Rect frame;
        Point cursor;
        IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            if (!GetWindowRect(window, out frame) || !GetCursorPos(out cursor)) return false;
        } finally {
            if (previousDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi);
        }
        double scale = GetDpiForWindow(window) / 96.0;
        int pressX = cursor.X - (int)Math.Round(dx * scale);
        int pressY = cursor.Y - (int)Math.Round(dy * scale);
        if (scale <= 0 || pressX < frame.Left || pressX >= frame.Right || pressY < frame.Top || pressY >= frame.Bottom)
            return false;
        if (Interlocked.CompareExchange(ref moving, 1, 0) != 0) return false;

        int ticket = Volatile.Read(ref cancellation);
        Thread thread = new Thread(delegate() {
            SetThreadDpiAwarenessContext(new IntPtr(-4));
            int lastX = frame.Left, lastY = frame.Top;
            const uint moveOnly = 0x0001 | 0x0004 | 0x0010; // NOSIZE, NOZORDER, NOACTIVATE
            bool highResolution = timeBeginPeriod(1) == 0;
            try {
                Point point;
                while (ticket == Volatile.Read(ref cancellation) && GetAsyncKeyState(primary) < 0 &&
                    IsWindowVisible(window) && GetCursorPos(out point)) {
                    int x = frame.Left + point.X - pressX, y = frame.Top + point.Y - pressY;
                    if (x != lastX || y != lastY) {
                        if (!SetWindowPos(window, IntPtr.Zero, x, y, 0, 0, moveOnly)) break;
                        lastX = x;
                        lastY = y;
                    }
                    Thread.Sleep(5);
                }
            } finally {
                if (highResolution) timeEndPeriod(1);
                Interlocked.Exchange(ref moving, 0);
            }
        });
        thread.IsBackground = true;
        thread.Start();
        return true;
    }
}
'@

while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        if ($line -eq 'warm') {
            [Console]::WriteLine('ok')
        } elseif ($line -eq 'stop') {
            [MiniMaxPetDrag]::Stop()
            [Console]::WriteLine('ok')
        } elseif ($line -match '^drag (-?\d+) (-?\d+)$') {
            $started = [MiniMaxPetDrag]::Start([int]$Matches[1], [int]$Matches[2])
            [Console]::WriteLine($(if ($started) {'ok'} else {'ignored'}))
        } else {
            [Console]::WriteLine('error')
        }
    } catch {
        [Console]::WriteLine('error')
    }
}
