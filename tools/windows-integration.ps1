param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][ValidateSet('apply', 'restore')][string]$Action,
    [string]$ShortcutDirectory = [Environment]::GetFolderPath('Programs'),
    [string]$SoftwareKey = 'Software'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$launcher = Join-Path $Root 'irudd-text.exe'
$shortcut = Join-Path $ShortcutDirectory 'irudd-text.lnk'
$checkpoint = Join-Path $Backup 'previous.clixml'

$currentUser = [Microsoft.Win32.Registry]::CurrentUser
$appName = 'irudd-text'
$capabilities = "$SoftwareKey\$appName\Capabilities"
$fileTypes = @(
    @{ Id = "$appName.markdown"; Name = 'Markdown document'; Extensions = @('.md', '.markdown') }
    @{ Id = "$appName.text"; Name = 'Text document'; Extensions = @('.txt') }
    @{ Id = "$appName.html"; Name = 'HTML document'; Extensions = @('.html', '.htm') }
)
$ownKeys = @($capabilities) + @($fileTypes | ForEach-Object { "$SoftwareKey\Classes\$($_.Id)" })

function New-RegistryText([string]$Key, [string]$Name, [string]$Text) {
    [pscustomobject]@{ Key = $Key; Name = $Name; Text = $Text }
}

# Windows only lets the user choose a default app. These entries make irudd-text one of the choices.
function Get-WantedRegistration {
    New-RegistryText $capabilities 'ApplicationName' $appName
    New-RegistryText $capabilities 'ApplicationDescription' 'A text editor you share with your agents.'
    New-RegistryText $capabilities 'ApplicationIcon' "$launcher,0"
    foreach ($type in $fileTypes) {
        $class = "$SoftwareKey\Classes\$($type.Id)"
        New-RegistryText $class '' $type.Name
        New-RegistryText "$class\Application" 'ApplicationName' $appName
        New-RegistryText "$class\Application" 'ApplicationIcon' "$launcher,0"
        New-RegistryText "$class\DefaultIcon" '' "$launcher,0"
        New-RegistryText "$class\shell\open\command" '' "`"$launcher`" `"%1`""
        foreach ($extension in $type.Extensions) {
            New-RegistryText "$capabilities\FileAssociations" $extension $type.Id
            New-RegistryText "$SoftwareKey\Classes\$extension\OpenWithProgids" $type.Id ''
        }
    }
    New-RegistryText "$SoftwareKey\RegisteredApplications" $appName $capabilities
}

function Read-RegistryTree([string]$Path) {
    $key = $currentUser.OpenSubKey($Path)
    if (-not $key) { return }
    try {
        foreach ($name in $key.GetValueNames()) { New-RegistryText $Path $name $key.GetValue($name) }
        foreach ($child in $key.GetSubKeyNames()) { Read-RegistryTree "$Path\$child" }
    } finally { $key.Dispose() }
}

function Get-CurrentRegistration {
    foreach ($path in $ownKeys) { Read-RegistryTree $path }
    foreach ($entry in Get-WantedRegistration) {
        if ($ownKeys | Where-Object { $entry.Key -eq $_ -or $entry.Key.StartsWith("$_\") }) { continue }
        $key = $currentUser.OpenSubKey($entry.Key)
        if (-not $key) { continue }
        try {
            if ($key.GetValueNames() -contains $entry.Name) { New-RegistryText $entry.Key $entry.Name $key.GetValue($entry.Name) }
        } finally { $key.Dispose() }
    }
}

function Select-Missing([object[]]$Entries, [object[]]$From) {
    $Entries | Where-Object {
        $entry = $_
        -not ($From | Where-Object { $_.Key -eq $entry.Key -and $_.Name -eq $entry.Name -and $_.Text -ceq $entry.Text })
    }
}

function Send-FileTypesChanged {
    if ($SoftwareKey -ne 'Software') { return }
    try {
        $shell32 = Add-Type -Namespace IruddText -Name Shell32 -PassThru -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);'
        $associationsChanged = 0x08000000
        $flushWithoutWaiting = 0x3000
        $shell32::SHChangeNotify($associationsChanged, $flushWithoutWaiting, [IntPtr]::Zero, [IntPtr]::Zero)
    } catch { Write-Host ('Windows may list irudd-text for files only after you sign in again. ' + $_.Exception.Message) }
}

# Entries are changed in place. If a file type vanished for a moment, Windows could drop the user's choice.
function Set-Registration([object[]]$Before, [object[]]$After) {
    $toWrite = @(Select-Missing $After $Before)
    $toRemove = @($Before | Where-Object {
            $entry = $_
            -not ($After | Where-Object { $_.Key -eq $entry.Key -and $_.Name -eq $entry.Name })
        })
    foreach ($entry in $toWrite) {
        $key = $currentUser.CreateSubKey($entry.Key)
        try { $key.SetValue($entry.Name, $entry.Text) } finally { $key.Dispose() }
    }
    foreach ($entry in $toRemove) {
        $key = $currentUser.OpenSubKey($entry.Key, $true)
        if (-not $key) { continue }
        try { $key.DeleteValue($entry.Name, $false) } finally { $key.Dispose() }
    }
    foreach ($path in $ownKeys) {
        if (-not ($After | Where-Object { $_.Key -eq $path -or $_.Key.StartsWith("$path\") })) { $currentUser.DeleteSubKeyTree($path, $false) }
    }
    $appKey = $currentUser.OpenSubKey("$SoftwareKey\$appName")
    if ($appKey) {
        $isEmpty = $appKey.SubKeyCount + $appKey.ValueCount -eq 0
        $appKey.Dispose()
        if ($isEmpty) { $currentUser.DeleteSubKey("$SoftwareKey\$appName", $false) }
    }
    if ($toWrite.Count + $toRemove.Count -gt 0) { Send-FileTypesChanged }
}

if ($Action -eq 'restore') {
    if (-not (Test-Path -LiteralPath $checkpoint)) { return }
    $previous = Import-Clixml -LiteralPath $checkpoint
    try {
        if ($null -ne $previous.Registration) { Set-Registration @(Get-CurrentRegistration) @($previous.Registration) }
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
function Write-RegistrationProblem([string]$Reason) {
    Write-Host ('Could not offer irudd-text for files in Windows. ' + $Reason)
}

# A locked registry key must not stop an install or update. The app works without its file types.
$registration = $null
try { $registration = @(Get-CurrentRegistration) } catch { Write-RegistrationProblem $_.Exception.Message }
@{ Shortcut = $hadShortcut; Registration = $registration } | Export-Clixml -LiteralPath $checkpoint
New-Item -ItemType Directory -Force -Path $ShortcutDirectory | Out-Null
$process = Start-Process -FilePath $launcher -ArgumentList ('--irudd-text-shortcut "' + $shortcut + '"') -WindowStyle Hidden -PassThru -Wait
if ($process.ExitCode -ne 0) { throw 'Could not create the irudd-text Start menu shortcut.' }
if ($null -eq $registration) { return }
try { Set-Registration $registration @(Get-WantedRegistration) } catch {
    Write-RegistrationProblem $_.Exception.Message
    try { Set-Registration @(Get-CurrentRegistration) $registration } catch { Write-Host $_.Exception.Message }
}
