# -ScriptArgs because -Args is PowerShell's own $args and gets dropped silently
param([string]$Step = 'all', [string]$ScriptArgs = '')
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$dir = Join-Path $root '_scratch\hands-loop'
New-Item -ItemType Directory -Force (Join-Path $dir 'logs') | Out-Null
$python = 'python'
if ($env:KEYFALL_ENV) {
  $env:PATH = "$env:KEYFALL_ENV\Library\bin;" + $env:PATH
  $env:KEYFALL_FFMPEG = "$env:KEYFALL_ENV\Library\bin\ffmpeg.exe"
  $python = "$env:KEYFALL_ENV\python.exe"
}
$env:OPENCV_FOR_THREADS_NUM = '2'
$env:OMP_NUM_THREADS = '2'
$env:MKL_NUM_THREADS = '2'
function Run([string]$Log, [string]$Exe, [string[]]$ExeArgs, [int]$TimeoutSec, [long]$Mask = 0xFFF000) {
  $out = Join-Path $dir "logs\$Log.log"; $err = Join-Path $dir "logs\$Log.err"
  $p = Start-Process -FilePath $Exe -ArgumentList $ExeArgs -WorkingDirectory $root -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $null = $p.Handle  # else ExitCode reads empty after WaitForExit
  try { $p.PriorityClass = 'BelowNormal'; $p.ProcessorAffinity = [IntPtr]$Mask } catch {}
  "$(Get-Date -Format s) $Log pid $($p.Id)" | Add-Content (Join-Path $dir 'pids.txt')
  if (-not $p.WaitForExit($TimeoutSec * 1000)) { "$Log timeout after $TimeoutSec s, pid $($p.Id) still running" } else { "$Log exit $($p.ExitCode)" }
}
$extra = @()
if ($ScriptArgs) { $extra = $ScriptArgs -split ' ' }
if ($Step -eq 'all' -or $Step -eq 'prepare') { Run 'prepare' 'node' (@('tools/hands-loop/prepare.ts') + $extra) 600 }
if ($Step -eq 'all' -or $Step -eq 'render') { Run 'render' $python (@('-I', 'tools/hands-loop/render_all.py') + $extra) 43200 0xF00000 }
if ($Step -eq 'all' -or $Step -eq 'pipeline') { Run 'pipeline' 'node' (@('tools/hands-loop/pipeline.ts') + $extra) 43200 0xFC0000 }
