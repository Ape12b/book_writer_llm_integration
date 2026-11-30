# Collects a SAFE summary for a bug report. It reads no book, manuscript, note, database content, API key or setting value.
# It prints: Nocturne build info, Windows version, and the NAMES and SIZES of the files in the Nocturne data folder.
# Usage:  powershell -ExecutionPolicy Bypass -File collect-diagnostics.ps1 [-AppFolder "C:\path\to\Nocturne"]
param([string]$AppFolder = "$env:LOCALAPPDATA\Programs\Nocturne")
$data = Join-Path $env:APPDATA 'Nocturne\NocturneData'
"== Nocturne diagnostics ($(Get-Date -Format s)) =="
"Windows: " + [Environment]::OSVersion.VersionString + " | 64-bit: " + [Environment]::Is64BitOperatingSystem
$info = Join-Path $AppFolder 'resources\build-info.json'
if (Test-Path $info) { "Build info:"; Get-Content $info } else { "build-info.json not found under $AppFolder (pass -AppFolder with the folder that contains Nocturne.exe)" }
"Data folder: $data  exists: $(Test-Path $data)"
if (Test-Path $data) {
  $files = Get-ChildItem $data -Recurse -File
  "Files: $($files.Count), total $([math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB, 2)) MB"
  # Top-level folders and the database files only; paths below originals/ are hashes, never titles.
  Get-ChildItem $data | ForEach-Object { if ($_.PSIsContainer) { "  [dir] " + $_.Name + "  files: " + (Get-ChildItem $_.FullName -Recurse -File | Measure-Object).Count } else { "  " + $_.Name + "  " + $_.Length + " bytes" } }
}
"== End. Review the text above before sharing it. No file contents were read. =="
