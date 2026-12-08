$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class QuotaBadgeRegion {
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
    private static extern bool GetClientRect(IntPtr window, out Rect rectangle);
    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y, int w, int h, uint flags);
    [DllImport("winmm.dll")]
    private static extern uint timeBeginPeriod(uint period);
    [DllImport("winmm.dll")]
    private static extern uint timeEndPeriod(uint period);
    [DllImport("user32.dll")]
    private static extern int SetWindowRgn(IntPtr window, IntPtr region, bool redraw);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateEllipticRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")]
    private static extern int CombineRgn(IntPtr destination, IntPtr first, IntPtr second, int operation);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr region);

    private static IntPtr FindQuotaWindow() {
        IntPtr window = FindWindow("Chrome_WidgetWin_1", "Agent 额度看板");
        IntPtr main = FindWindow("Chrome_WidgetWin_1", "MiniMax Code");
        uint owner, mainOwner;
        GetWindowThreadProcessId(window, out owner);
        GetWindowThreadProcessId(main, out mainOwner);
        if (window == IntPtr.Zero || !IsWindowVisible(window) || owner == 0 || owner != mainOwner)
            throw new InvalidOperationException("Quota popout is unavailable.");
        using (Process process = Process.GetProcessById((int)owner)) {
            if (process.ProcessName != "MiniMax Code")
                throw new InvalidOperationException("Unexpected quota popout owner.");
        }
        return window;
    }

    public static bool StartMove(int dx, int dy) {
        IntPtr window = FindQuotaWindow();
        int primary = GetSystemMetrics(23) != 0 ? 2 : 1; // SM_SWAPBUTTON
        if (GetAsyncKeyState(primary) >= 0) return false;
        Rect frame;
        Point cursor;
        IntPtr oldDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            if (!GetWindowRect(window, out frame) || !GetCursorPos(out cursor)) return false;
        } finally {
            if (oldDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(oldDpi);
        }
        double scale = GetDpiForWindow(window) / 96.0;
        int pressX = cursor.X - (int)Math.Round(dx * scale);
        int pressY = cursor.Y - (int)Math.Round(dy * scale);
        if (scale <= 0 || pressX < frame.Left || pressX >= frame.Right || pressY < frame.Top || pressY >= frame.Bottom)
            return false;
        if (Interlocked.CompareExchange(ref moving, 1, 0) != 0) return false;
        int ticket = Volatile.Read(ref cancellation);
        int offsetX = frame.Left - cursor.X + (int)Math.Round(dx * scale);
        int offsetY = frame.Top - cursor.Y + (int)Math.Round(dy * scale);
        Thread thread = new Thread(delegate() {
            SetThreadDpiAwarenessContext(new IntPtr(-4));
            int lastX = frame.Left;
            int lastY = frame.Top;
            const uint moveOnly = 0x0001 | 0x0004 | 0x0010; // NOSIZE, NOZORDER, NOACTIVATE
            bool highResolution = timeBeginPeriod(1) == 0;
            try {
                Point current;
                while (ticket == Volatile.Read(ref cancellation) && GetAsyncKeyState(primary) < 0 &&
                    IsWindowVisible(window) && GetCursorPos(out current)) {
                    int x = current.X + offsetX;
                    int y = current.Y + offsetY;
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

    public static void StopMove() {
        Interlocked.Increment(ref cancellation);
    }

    public static void Apply(int badgeCount) {
        if (badgeCount < 0 || badgeCount > 4) throw new ArgumentOutOfRangeException("badgeCount");
        IntPtr window = FindQuotaWindow();

        if (badgeCount == 0) {
            if (SetWindowRgn(window, IntPtr.Zero, true) == 0)
                throw new InvalidOperationException("Could not restore the quota window region.");
            return;
        }

        IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        IntPtr region = IntPtr.Zero;
        try {
            double scale = GetDpiForWindow(window) / 96.0;
            Rect outer, client;
            Point origin = new Point();
            if (scale <= 0 || !GetWindowRect(window, out outer) ||
                !GetClientRect(window, out client) || !ClientToScreen(window, ref origin) ||
                Math.Abs(client.Right / scale - 200) > 4 || Math.Abs(client.Bottom / scale - 200) > 4)
                throw new InvalidOperationException("Quota popout is not at its dock size.");

            // The web view places 40 px circles 4 px apart and leaves 8 px of body padding.
            int bottom = origin.Y - outer.Top + client.Bottom - (int)Math.Round(8 * scale);
            int rightEdge = origin.X - outer.Left + client.Right;
            int size = (int)Math.Round(40 * scale);
            region = CreateRectRgn(0, 0, 0, 0);
            if (region == IntPtr.Zero) throw new InvalidOperationException("Could not allocate the quota window region.");
            for (int index = 0; index < badgeCount; index++) {
                int right = rightEdge - (int)Math.Round((8 + 44 * index) * scale);
                IntPtr circle = CreateEllipticRgn(right - size - 1, bottom - size - 1, right + 1, bottom + 1);
                if (circle == IntPtr.Zero) throw new InvalidOperationException("Could not allocate the quota badge region.");
                try {
                    if (CombineRgn(region, region, circle, 2) == 0)
                        throw new InvalidOperationException("Could not combine the quota badge regions.");
                } finally {
                    DeleteObject(circle);
                }
            }
            if (SetWindowRgn(window, region, true) == 0)
                throw new InvalidOperationException("Could not apply the quota window region.");
            region = IntPtr.Zero;
        } finally {
            if (region != IntPtr.Zero) DeleteObject(region);
            if (previousDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi);
        }
    }
}
'@

while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        if ($line -eq 'warm') {
            [Console]::WriteLine('ok')
        } elseif ($line -eq 'stop') {
            [QuotaBadgeRegion]::StopMove()
            [Console]::WriteLine('ok')
        } elseif ($line -match '^move (-?\d+) (-?\d+)$') {
            $started = [QuotaBadgeRegion]::StartMove([int]$Matches[1], [int]$Matches[2])
            [Console]::WriteLine($(if ($started) {'ok'} else {'ignored'}))
        } else {
            [QuotaBadgeRegion]::Apply([int]$line)
            [Console]::WriteLine('ok')
        }
    } catch {
        [Console]::WriteLine('error')
    }
}
