param([switch]$Cpu, [string]$Python = '')

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$venv = Join-Path $root '.venv'
$models = Join-Path $root 'models'
$work = Join-Path $root '.work'
$pins = Get-Content -Raw (Join-Path $root 'pins.json') | ConvertFrom-Json

New-Item -ItemType Directory -Force (Join-Path $work 'tmp'), $models | Out-Null
$env:TMP = Join-Path $work 'tmp'
$env:TEMP = $env:TMP
if (-not $env:PIP_CACHE_DIR) { $env:PIP_CACHE_DIR = Join-Path $work 'pip-cache' }
$env:PIP_DISABLE_PIP_VERSION_CHECK = '1'
$env:PYTHONNOUSERSITE = '1'

function Fail([string]$msg) {
  Write-Host "setup failed: $msg" -ForegroundColor Red
  exit 1
}

function Run([string]$what, [string]$exe, [string[]]$argv) {
  Write-Host "== $what"
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { Fail "$what (exit $LASTEXITCODE)" }
}

function Fetch([string]$url, [string]$dest) {
  $part = "$dest.part"
  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -fL --retry 3 --silent --show-error -o $part $url
    if ($LASTEXITCODE -ne 0) { Fail "download of $url (curl exit $LASTEXITCODE)" }
  } else {
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $part
  }
  Move-Item -Force $part $dest
}

function Sha256([string]$path) { (Get-FileHash -Algorithm SHA256 $path).Hash.ToLower() }

function InstallPaths {
  foreach ($hive in 'HKCU:\Software\Python', 'HKLM:\Software\Python', 'HKLM:\Software\WOW6432Node\Python') {
    if (Test-Path $hive) {
      Get-ChildItem $hive -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -eq 'InstallPath' } |
        ForEach-Object { (Get-ItemProperty $_.PSPath).'(default)' } | Where-Object { $_ }
    }
  }
}

function FindConda {
  if ($env:CONDA_EXE -and (Test-Path $env:CONDA_EXE)) { return $env:CONDA_EXE }
  $cmd = Get-Command conda.exe, conda.bat -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  $bases = @(InstallPaths) + @('miniconda3', 'anaconda3', 'miniforge3' | ForEach-Object { Join-Path $env:USERPROFILE $_; Join-Path $env:ProgramData $_ })
  foreach ($b in $bases) {
    foreach ($c in (Join-Path $b 'Scripts\conda.exe'), (Join-Path $b 'condabin\conda.bat')) { if (Test-Path $c) { return $c } }
  }
  return $null
}

# 312 for 3.12, no double quotes because Windows PowerShell mangles them for native programs
function PyVersion([string]$exe) {
  $ErrorActionPreference = 'Continue'
  $v = & $exe -c 'import sys; print(sys.version_info[0] * 100 + sys.version_info[1])' 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $v) { return 0 }
  return [int]$v.Trim()
}

function FindPython312 {
  if ($Python) { return $Python }
  foreach ($b in InstallPaths) {
    $exe = Join-Path $b 'python.exe'
    if ((Test-Path $exe) -and (PyVersion $exe) -ge 312) { return $exe }
  }
  return $null
}

function EnvPython {
  foreach ($p in (Join-Path $venv 'python.exe'), (Join-Path $venv 'Scripts\python.exe')) { if (Test-Path $p) { return $p } }
  return $null
}

$py = EnvPython
if (-not $py) {
  $conda = if ($Python) { $null } else { FindConda }
  if ($conda) {
    Run 'python 3.12 (conda)' $conda @('create', '-y', '-p', $venv, '--override-channels', '-c', 'conda-forge', 'python=3.12', 'pip')
  } else {
    $base = FindPython312
    if (-not $base) { Fail 'no conda and no Python 3.12 or newer found. Install Miniconda or Python 3.12, or pass -Python <path to python.exe>' }
    Run "python venv from $base" $base @('-m', 'venv', $venv)
  }
  $py = EnvPython
  if (-not $py) { Fail "no python.exe in $venv after creating it" }
}
if ((PyVersion $py) -lt 312) { Fail "$py is older than 3.12 (copisteria needs 3.12); delete tools\omr\.venv and run again" }

$cuda = $false
if (-not $Cpu -and (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
  & nvidia-smi -L | Out-Null
  $cuda = $LASTEXITCODE -eq 0
}
$tag = if ($cuda) { 'cu126' } else { 'cpu' }
$index = if ($cuda) { $pins.torch.cuda } else { $pins.torch.cpu }
# before torchvision, or it pulls the newest numpy and pillow
Run 'numpy, scipy, pillow, opencv, pypdfium2' $py @('-m', 'pip', 'install', '--no-warn-script-location', '-r', (Join-Path $root 'requirements.txt'))
Run "torch $($pins.torch.torch)+$tag" $py @('-m', 'pip', 'install', '--no-warn-script-location', "torch==$($pins.torch.torch)+$tag", "torchvision==$($pins.torch.torchvision)+$tag", '--index-url', $index)

$c = $pins.copisteria
$src = Join-Path $venv "src\copisteria-$($c.commit)"
if (-not (Test-Path (Join-Path $src 'pyproject.toml'))) {
  $zip = Join-Path $work "copisteria-$($c.commit).zip"
  Write-Host "== copisteria $($c.version) at $($c.commit.Substring(0, 7))"
  if (-not (Test-Path $zip) -or (Sha256 $zip) -ne $c.sha256) { Fetch $c.url $zip }
  if ((Sha256 $zip) -ne $c.sha256) { Remove-Item -Force $zip; Fail "the copisteria archive does not match pins.json ($($c.url))" }
  Expand-Archive -Force $zip (Join-Path $venv 'src')
  Remove-Item -Force $zip
}
$ErrorActionPreference = 'Continue'
$installed = & $py -I -c 'import copisteria; print(copisteria.__file__)' 2>$null
$ErrorActionPreference = 'Stop'
if (-not $installed -or -not "$installed".StartsWith($src, [StringComparison]::OrdinalIgnoreCase)) {
  # editable, copisteria reads models/yolo_v7_taxonomy.json from its source tree
  Run 'copisteria (editable, no deps)' $py @('-m', 'pip', 'install', '--no-warn-script-location', '--no-deps', '-e', $src)
}

foreach ($name in 'evidence', '28m', '2m') {
  $m = $pins.models.$name
  $dest = Join-Path $models $m.file
  if (-not (Test-Path $dest) -or (Sha256 $dest) -ne $m.sha256) {
    Write-Host "== model $($m.file)"
    Fetch $m.url $dest
  }
  if ((Sha256 $dest) -ne $m.sha256) { Remove-Item -Force $dest; Fail "$($m.file) does not match its sha256 in pins.json" }
  Write-Host "sha256 ok $($m.file)"
}
Fetch $pins.notice (Join-Path $models 'NOTICE')

Run 'engine check' $py @('-I', (Join-Path $root 'helper.py'), '--verify')

$gb = { param($p) '{0:N2} GB' -f ((Get-ChildItem -Recurse -File -Force $p | Measure-Object Length -Sum).Sum / 1GB) }
Write-Host "env $(& $gb $venv), models $(& $gb $models)"
Write-Host 'done. Start the helper with start-helper.cmd (or start.cmd, which starts it too).'
