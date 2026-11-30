param([int]$ProcId, [string]$Action, [string]$A1, [string]$A2, [string]$A3)
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
"@
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
function Find-Win($procId) {
  $found = New-Object System.Collections.ArrayList
  $cb = [W+EnumProc]{ param($h,$l) $p=0; [void][W]::GetWindowThreadProcessId($h,[ref]$p); if ($p -eq $procId -and [W]::IsWindowVisible($h)) { $sb=New-Object System.Text.StringBuilder 256; [void][W]::GetClassName($h,$sb,256); if ($sb.ToString() -like 'Chrome_WidgetWin*') { [void]$found.Add($h) } }; $true }
  [void][W]::EnumWindows($cb,[IntPtr]::Zero)
  if ($found.Count -eq 0) { throw "no window for pid $procId" }
  return $found[0]
}
$h = Find-Win $ProcId
switch ($Action) {
  'size' { [void][W]::ShowWindow($h, 9); [void][W]::SetWindowPos($h, [IntPtr]::Zero, 40, 20, [int]$A1, [int]$A2, 0x0044); 'ok' }
  'maximize' { [void][W]::ShowWindow($h, 3); 'ok' }
  'restore' { [void][W]::ShowWindow($h, 9); 'ok' }
  'minimize' { [void][W]::ShowWindow($h, 6); 'ok' }
  'foreground' { [void][W]::SetForegroundWindow($h); 'ok' }
  'bounds' { $r=New-Object W+RECT; [void][W]::GetWindowRect($h,[ref]$r); $c=New-Object W+RECT; [void][W]::GetClientRect($h,[ref]$c); (@{ x=$r.L; y=$r.T; w=$r.R-$r.L; h=$r.B-$r.T; clientW=$c.R; clientH=$c.B; maximized=[W]::IsZoomed($h) } | ConvertTo-Json -Compress) }
  'screenshot' {
    $r=New-Object W+RECT; [void][W]::GetWindowRect($h,[ref]$r)
    $bmp = New-Object System.Drawing.Bitmap ($r.R-$r.L), ($r.B-$r.T)
    $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($r.L,$r.T,0,0,$bmp.Size); $bmp.Save($A1); 'ok'
  }
  'screen' { $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp = New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0,0,0,0,$bmp.Size); $bmp.Save($A1); 'ok' }
  'esc' { $child = $h; $cb = [W+EnumProc]{ param($c,$l) $sb=New-Object System.Text.StringBuilder 256; [void][W]::GetClassName($c,$sb,256); if ($sb.ToString() -eq 'Chrome_RenderWidgetHostHWND') { $script:child = $c }; $true }; [void][W]::EnumChildWindows($h, $cb, [IntPtr]::Zero); [void][W]::PostMessage($script:child, 0x100, [IntPtr]0x1B, [IntPtr]0x00010001); Start-Sleep -Milliseconds 50; [void][W]::PostMessage($script:child, 0x101, [IntPtr]0x1B, [IntPtr]([int64]0xC0010001)); 'ok' }
  'f12' { $child = $h; $cb = [W+EnumProc]{ param($c,$l) $sb=New-Object System.Text.StringBuilder 256; [void][W]::GetClassName($c,$sb,256); if ($sb.ToString() -eq 'Chrome_RenderWidgetHostHWND') { $script:child = $c }; $true }; [void][W]::EnumChildWindows($h, $cb, [IntPtr]::Zero); [void][W]::PostMessage($script:child, 0x100, [IntPtr]0x7B, [IntPtr]0x00010001); Start-Sleep -Milliseconds 50; [void][W]::PostMessage($script:child, 0x101, [IntPtr]0x7B, [IntPtr]([int64]0xC0010001)); 'ok' }
  'close' { [void][W]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); 'ok' }
}


