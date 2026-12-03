# Scale Bar Studio - native folder picker (Windows PowerShell 5.1).
# Prints the selected folder path on stdout, or __CANCELLED__ when dismissed.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FolderPickerNative {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@

$script:foundHandle = [IntPtr]::Zero
$script:ownerPid = $PID

$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '选择包含显微图像的文件夹'
$dialog.ShowNewFolderButton = $false
$dialog.RootFolder = [System.Environment+SpecialFolder]::MyComputer

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({
    $script:foundHandle = [IntPtr]::Zero
    $callback = [FolderPickerNative+EnumWindowsProc] {
        param($hWnd, $lParam)
        $processId = [uint32]0
        [void][FolderPickerNative]::GetWindowThreadProcessId($hWnd, [ref]$processId)
        if ($processId -eq $script:ownerPid -and [FolderPickerNative]::IsWindowVisible($hWnd)) {
            $className = New-Object System.Text.StringBuilder 256
            [void][FolderPickerNative]::GetClassName($hWnd, $className, 256)
            if ($className.ToString() -eq '#32770') {
                $script:foundHandle = $hWnd
                return $false
            }
        }
        return $true
    }
    [void][FolderPickerNative]::EnumWindows($callback, [IntPtr]::Zero)
    if ($script:foundHandle -ne [IntPtr]::Zero) {
        [void][FolderPickerNative]::ShowWindow($script:foundHandle, 9)
        [void][FolderPickerNative]::SetForegroundWindow($script:foundHandle)
        $timer.Stop()
    }
})

$timer.Start()
$result = $dialog.ShowDialog()
$timer.Stop()
$timer.Dispose()
$dialog.Dispose()

if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dialog.SelectedPath
} else {
    Write-Output '__CANCELLED__'
}
