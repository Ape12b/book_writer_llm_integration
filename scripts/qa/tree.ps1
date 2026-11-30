param([int]$ProcId)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
  if ($w.Current.ProcessId -ne $ProcId) { continue }
  foreach ($k in $w.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($k.Current.ClassName -ne '#32770') { continue }
    foreach ($d in $k.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      $p = ($d.GetSupportedPatterns() | % { $_.ProgrammaticName -replace 'PatternIdentifiers.Pattern','' }) -join ','
      "{0} | id={1} | {2} | {3} | {4}" -f $d.Current.ControlType.ProgrammaticName, $d.Current.AutomationId, $d.Current.ClassName, $d.Current.Name, $p
    }
  }
}
