$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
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

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string title);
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
    [DllImport("winmm.dll")]
    private static extern uint timeBeginPeriod(uint period);
    [DllImport("winmm.dll")]
    private static extern uint timeEndPeriod(uint period);

    public static void Stop() {
        Interlocked.Increment(ref cancellation);
    }

    private static IntPtr FindPetWindow() {
        IntPtr window = FindWindow("Chrome_WidgetWin_1", "MiniMax Pet");
        uint owner;
        GetWindowThreadProcessId(window, out owner);
        if (window == IntPtr.Zero || !IsWindowVisible(window) || owner == 0) return IntPtr.Zero;
        // Either app can run beside the other; the pet belongs to the one whose main window shares its process.
        string app = null;
        foreach (string title in new[] { "MiniMax Code", "MiniMax Internal Code" }) {
            IntPtr main = FindWindow("Chrome_WidgetWin_1", title);
            uint mainOwner;
            GetWindowThreadProcessId(main, out mainOwner);
            if (main != IntPtr.Zero && mainOwner == owner) { app = title; break; }
        }
        if (app == null) return IntPtr.Zero;
        try {
            using (Process process = Process.GetProcessById((int)owner)) {
                if (process.ProcessName != app) return IntPtr.Zero;
            }
        } catch (ArgumentException) { return IntPtr.Zero; }
          catch (InvalidOperationException) { return IntPtr.Zero; }
        return window;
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
