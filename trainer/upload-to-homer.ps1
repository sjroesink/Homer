param(
  [Parameter(Mandatory = $true)]
  [string]$TflitePath,

  [string]$JsonPath = "",

  [string]$Name = "",

  [string]$HomerUrl = "https://homer.roes.ink",

  [double]$ProbabilityCutoff = 0,

  [int]$SlidingWindowSize = 0,

  [switch]$NoActivate
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $TflitePath)) {
  throw "TFLite file not found: $TflitePath"
}

$resolvedTflite = (Resolve-Path $TflitePath).Path
$tfliteBytes = [System.IO.File]::ReadAllBytes($resolvedTflite)
$tfliteBase64 = [System.Convert]::ToBase64String($tfliteBytes)

if ([string]::IsNullOrWhiteSpace($JsonPath)) {
  $candidate = [System.IO.Path]::ChangeExtension($resolvedTflite, ".json")
  if (Test-Path $candidate) {
    $JsonPath = $candidate
  }
}

$manifestJson = $null
if (-not [string]::IsNullOrWhiteSpace($JsonPath) -and (Test-Path $JsonPath)) {
  $manifestJson = Get-Content -Raw -Path $JsonPath
}

$payload = @{
  filename     = [System.IO.Path]::GetFileName($resolvedTflite)
  tfliteBase64 = $tfliteBase64
  activate     = (-not $NoActivate.IsPresent)
}

if (-not [string]::IsNullOrWhiteSpace($Name)) {
  $payload.name = $Name
}
if ($null -ne $manifestJson) {
  $payload.manifestJson = $manifestJson
}
if ($ProbabilityCutoff -gt 0) {
  $payload.probabilityCutoff = $ProbabilityCutoff
}
if ($SlidingWindowSize -gt 0) {
  $payload.slidingWindowSize = $SlidingWindowSize
}

$body = $payload | ConvertTo-Json -Depth 5
$endpoint = "$($HomerUrl.TrimEnd('/'))/api/wakewords"

Write-Host "Uploading $([System.IO.Path]::GetFileName($resolvedTflite)) ($($tfliteBytes.Length) bytes) to $endpoint ..." -ForegroundColor Cyan
$resp = Invoke-RestMethod -Method Post -Uri $endpoint -ContentType "application/json" -Body $body
Write-Host "Uploaded & active wake word: $($resp.model.name) (id: $($resp.model.id), cutoff: $($resp.model.probabilityCutoff))" -ForegroundColor Green
