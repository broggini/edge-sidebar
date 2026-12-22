# Tells Edge where the width helper is, for this Windows user only.
#   setup.ps1           sets it up
#   setup.ps1 -Remove   undoes it; afterwards this folder can be deleted
param([switch]$Remove)
$key = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\sidebar_apps.width'
if ($Remove) {
    if (Test-Path $key) { Remove-Item $key }
    'Removed. Edge no longer starts the width helper.'
} else {
    New-Item $key -Force -Value (Join-Path $PSScriptRoot 'host.json') | Out-Null
    "Set up: $((Get-Item $key).GetValue(''))"
}
