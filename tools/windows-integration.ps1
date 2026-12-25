param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][ValidateSet('apply', 'restore')][string]$Action
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$launcher = Join-Path $Root 'irudd-text.exe'
$shortcutDirectory = [Environment]::GetFolderPath('Programs')
$shortcut = Join-Path $shortcutDirectory 'irudd-text.lnk'
$checkpoint = Join-Path $Backup 'previous.clixml'

if ($Action -eq 'restore') {
    if (-not (Test-Path -LiteralPath $checkpoint)) { return }
    $previous = Import-Clixml -LiteralPath $checkpoint
    try {
        if ($previous.Shortcut) { Copy-Item -LiteralPath (Join-Path $Backup 'irudd-text.lnk') -Destination $shortcut -Force }
        elseif (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
    } catch {
        throw ($_.Exception.Message + '. Backups remain at ' + $Backup)
    }
    return
}

$hadShortcut = Test-Path -LiteralPath $shortcut
if ($hadShortcut) {
    $shell = New-Object -ComObject WScript.Shell
    if ($shell.CreateShortcut($shortcut).TargetPath -ne $launcher) {
        throw "$shortcut belongs to another application. Move it aside and retry."
    }
    Copy-Item -LiteralPath $shortcut -Destination (Join-Path $Backup 'irudd-text.lnk')
}
@{ Shortcut = $hadShortcut } | Export-Clixml -LiteralPath $checkpoint
New-Item -ItemType Directory -Force -Path $shortcutDirectory | Out-Null
$process = Start-Process -FilePath $launcher -ArgumentList ('--irudd-text-shortcut "' + $shortcut + '"') -WindowStyle Hidden -PassThru -Wait
if ($process.ExitCode -ne 0) { throw 'Could not create the irudd-text Start menu shortcut.' }
