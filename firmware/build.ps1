param(
  [string]$IdfImage = "espressif/idf:v5.3.2",
  [string]$Version = "0.2.0"
)

$ErrorActionPreference = "Stop"
$FirmwareDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DistDir = Join-Path $FirmwareDir "dist"
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

$BuildCmd = @'
set -e
idf.py set-target esp32s3
idf.py build
EXTRA_ARGS=""
if [ -f build/srmodels/srmodels.bin ]; then
  MODEL_OFFSET=$(python3 -c "import json; p=json.load(open('build/flasher_args.json')); print(next((k for k,v in p['flash_files'].items() if 'srmodels' in v), ''))")
  if [ -n "$MODEL_OFFSET" ]; then
    EXTRA_ARGS="$MODEL_OFFSET build/srmodels/srmodels.bin"
  fi
fi
esptool.py --chip esp32s3 merge_bin -o /project/dist/homer-box3-merged.bin \
  --flash_mode dio --flash_freq 80m --flash_size 16MB \
  0x0 build/bootloader/bootloader.bin \
  0x8000 build/partition_table/partition-table.bin \
  0x10000 build/homer_box3.bin \
  $EXTRA_ARGS
'@ -replace "`r`n", "`n"

docker run --rm -v "${FirmwareDir}:/project" -w /project $IdfImage bash -lc $BuildCmd
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$BinPath = Join-Path $DistDir "homer-box3-merged.bin"
$BinSize = (Get-Item $BinPath).Length
$BuiltAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

$Manifest = @{
  name = "Homer ESP32-S3-BOX-3 Satellite"
  version = $Version
  chipFamily = "ESP32-S3"
  board = "esp32-s3-box-3"
  builtAt = $BuiltAt
  available = $true
  parts = @(
    @{
      path = "homer-box3-merged.bin"
      offset = 0
      size = $BinSize
    }
  )
} | ConvertTo-Json -Depth 4

Set-Content -Path (Join-Path $DistDir "manifest.json") -Value $Manifest -Encoding utf8
Write-Host "Built $BinPath ($BinSize bytes)"
