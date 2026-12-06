# Descarga - registra el motor de la extension en Chrome, Edge y Brave (una sola vez).
# Despues Chrome lo arranca solo cada vez que hace falta. Con -Quitar lo desregistra.
param([switch]$Quitar)
$ErrorActionPreference = 'Stop'
$nombre = 'com.eyverqt.talaria'
$ids = @('gmgangilpefhcfckfdmnboapbahcdmop', 'apncpgdimjdabkegefmgfbbbomifgnpe')   # Descarga y Música, fijos por "key" en sus manifest.json
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$navegadores = @('Google\Chrome', 'Microsoft\Edge', 'BraveSoftware\Brave-Browser', 'Chromium')

if ($Quitar) {
  foreach ($n in $navegadores) { Remove-Item "HKCU:\Software\$n\NativeMessagingHosts\$nombre" -ErrorAction SilentlyContinue }
  Write-Output 'Motor desregistrado.'
  exit 0
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Write-Output 'Falta Node.js 20 o superior: winget install OpenJS.NodeJS.LTS'
  exit 1
}

# El .bat lleva la ruta absoluta de Node: Chrome no siempre hereda el PATH completo
$bat = Join-Path $dir 'talaria-host.bat'
"@echo off`r`n`"$node`" `"%~dp0talaria-host.mjs`" %*`r`n" | Set-Content -Path $bat -Encoding ASCII -NoNewline

$json = Join-Path $dir "$nombre.json"
[ordered]@{
  name            = $nombre
  description     = 'Motor de Descarga (yt-dlp) para la extension'
  path            = $bat
  type            = 'stdio'
  allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
} | ConvertTo-Json | ForEach-Object { [IO.File]::WriteAllText($json, $_, (New-Object Text.UTF8Encoding $false)) }   # sin BOM

foreach ($n in $navegadores) {
  $clave = "HKCU:\Software\$n\NativeMessagingHosts\$nombre"
  New-Item -Path $clave -Force | Out-Null
  Set-Item -Path $clave -Value $json
}
Write-Output "Motor registrado ($node). Recarga la extension en chrome://extensions."
