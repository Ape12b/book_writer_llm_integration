param([int]$ProcId, [string]$TitleLike, [string]$Path, [string]$Mode = 'fill', [int]$TimeoutSec = 20)
# QA helper (Task 14). Drives a REAL Windows common file dialog owned by the Electron process.
# Finding: UIAutomation (owned dialogs are children of the owner window). Typing: Win32 WM_SETTEXT into the dialog's own File name edit and
# BM_CLICK on its default button. NO keystrokes or clipboard are used, so nothing can leak into another application.
# Mode: fill | cancel | probe
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public class D {
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string cls, string title);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern IntPtr SendMessageSb(IntPtr h, uint m, IntPtr w, System.Text.StringBuilder l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
}
"@
$root = [System.Windows.Automation.AutomationElement]::RootElement
$deadline = (Get-Date).AddSeconds($TimeoutSec); $dlg = $null
while ((Get-Date) -lt $deadline -and -not $dlg) {
  foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($w.Current.ProcessId -ne $ProcId) { continue }
    foreach ($k in $w.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
      if ($k.Current.ClassName -eq '#32770' -and $k.Current.Name -like "*$TitleLike*") { $dlg = $k; break }
    }
    if ($dlg) { break }
  }
  if (-not $dlg) { Start-Sleep -Milliseconds 250 }
}
if (-not $dlg) { 'NO_DIALOG'; exit 2 }
$h = [IntPtr]$dlg.Current.NativeWindowHandle
if ($Mode -eq 'probe') { "DIALOG: " + $dlg.Current.Name; exit 0 }
if ($Mode -eq 'cancel') { $b = [D]::GetDlgItem($h, 2); [void][D]::SendMessage($b, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero); 'CANCELLED ' + $dlg.Current.Name; exit 0 }
$cbx = [D]::GetDlgItem($h, 1148)
$cb = [D]::FindWindowEx($cbx, [IntPtr]::Zero, 'ComboBox', $null)
$ed = [D]::FindWindowEx($cb, [IntPtr]::Zero, 'Edit', $null)
if ($ed -ne [IntPtr]::Zero) { [void][D]::SendMessage($ed, 0x000C, [IntPtr]::Zero, $Path) }
else {
  # Save dialogs host the File name box in DirectUI: set it through UI Automation's ValuePattern (still no keystrokes).
  # In the Save dialog the File name box is a Win32 Edit (id 1001) inside FileNameControlHost: found via UIA, written with WM_SETTEXT.
  $fn = $dlg.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, '1001')),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Edit')))))
  if (-not $fn -or $fn.Current.NativeWindowHandle -eq 0) { 'NO_EDIT'; exit 3 }
  $ed = [IntPtr]$fn.Current.NativeWindowHandle
  # WM_SETTEXT alone is ignored by the Save dialog (it saved under the default name). Clear, then send WM_CHAR to THIS edit window only.
  [void][D]::SendMessage($ed, 0x000C, [IntPtr]::Zero, '')
  foreach ($ch in $Path.ToCharArray()) { [void][D]::SendMessage($ed, 0x0102, [IntPtr][int]$ch, [IntPtr]::Zero) }
}
# Safety: never press Save/Open unless the box really holds the requested path; otherwise cancel.
$sb = New-Object System.Text.StringBuilder 1024; [void][D]::SendMessageSb($ed, 0x000D, [IntPtr]1024, $sb)
if ($sb.ToString() -ne $Path) { [void][D]::SendMessage([D]::GetDlgItem($h, 2), 0xF5, [IntPtr]::Zero, [IntPtr]::Zero); 'TEXT_MISMATCH (cancelled): ' + $sb.ToString(); exit 5 }
Start-Sleep -Milliseconds 300
[void][D]::SendMessage([D]::GetDlgItem($h, 1), 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
'FILLED ' + $dlg.Current.Name

