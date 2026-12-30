# Installs a signed 0.0.1, lets it update itself to 0.0.2. For throwaway Windows runners only.
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:RUNNER_TEMP 'update'
New-Item -ItemType Directory -Force "$work/files" | Out-Null
$key = "$work/key.pem"
openssl genrsa -out $key 3072
openssl pkey -in $key -pubout -outform DER -out "$work/key.der"
$env:REMOTEAPP_UPDATE_KEY = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$work/key.der"))
foreach ($version in '0.0.1', '0.0.2') {
  ./windows/release.ps1 -Architecture x64 -Version $version | Out-Host
}
Copy-Item dist/RemoteApp-0.0.2-windows-x64-setup.exe $work/files/
node scripts/generate-latest-json.mjs 0.0.2 "$work/files" $key http://127.0.0.1:8899
if ($LASTEXITCODE -ne 0) { throw 'Manifest failed' }
$server = Start-Process python -ArgumentList '-m', 'http.server', '8899', '--bind', '127.0.0.1', '--directory', "$work/files" -PassThru
$env:REMOTEAPP_UPDATE_URL = 'http://127.0.0.1:8899/latest.json'
# -Wait would also wait for the app that the installer starts.
$setup = Start-Process dist/RemoteApp-0.0.1-windows-x64-setup.exe -ArgumentList '/VERYSILENT' -PassThru
if (-not $setup.WaitForExit(120000)) { throw 'The installer did not finish' }
$folder = foreach ($hive in 'HKLM:', 'HKCU:') { (Get-ItemProperty "$hive\Software\RemoteApp" -ErrorAction SilentlyContinue).InstallLocation }
$folder = @($folder | Where-Object { $_ })[0]
Write-Host "installed in $folder"
Get-Process RemoteApp -ErrorAction SilentlyContinue | Format-Table Id, SessionId, Path | Out-Host
Get-CimInstance Win32_Service -Filter "PathName LIKE '%RemoteApp%'" | Format-List Name, State, PathName, StartName | Out-Host
function Installed { (Get-Item "$folder\RemoteApp.exe").VersionInfo.FileVersion }
if ((Installed) -notlike '0.0.1*') { throw "Unexpected version $(Installed)" }
$cli = "$folder\remoteapp.com"
& $cli start | Out-Host

# A changed manifest must be refused.
$manifest = Get-Content "$work/files/latest.json" -Raw
Set-Content "$work/files/latest.json" $manifest.Replace('0.0.2', '0.0.3') -NoNewline
$refused = ''
for ($i = 0; $i -lt 30 -and $refused -notmatch 'not signed'; $i++) {
  Start-Sleep 2
  $refused = (& $cli update 2>&1 | Out-String); Write-Host $refused
  if ($refused -match 'Updating') { throw 'Accepted a changed manifest' }
}
if ($refused -notmatch 'not signed') { throw 'The changed manifest was not refused' }
Set-Content "$work/files/latest.json" $manifest -NoNewline
& $cli update 2>&1 | Out-Host
for ($i = 0; $i -lt 60 -and (Installed) -notlike '0.0.2*'; $i++) { Start-Sleep 2 }
if ((Installed) -notlike '0.0.2*') { throw "Still $(Installed)" }
$running = $null
for ($i = 0; $i -lt 30 -and -not $running; $i++) { Start-Sleep 2; $running = Get-Process RemoteApp -ErrorAction SilentlyContinue }
if (-not $running) { throw 'RemoteApp did not start again' }
Write-Host 'PASS: updated from 0.0.1 to 0.0.2 and started again'

# Nobody touches this computer, so the old version has to update itself while its window is open.
Add-Type -Namespace Smoke -Name User -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string name, IntPtr title);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
'@
function WindowOpen { $w = [Smoke.User]::FindWindowW('RemoteApp.NativePanel', [IntPtr]::Zero); $w -ne [IntPtr]::Zero -and [Smoke.User]::IsWindowVisible($w) }
$setup = Start-Process dist/RemoteApp-0.0.1-windows-x64-setup.exe -ArgumentList '/VERYSILENT', '--open-panel' -PassThru
if (-not $setup.WaitForExit(120000)) { throw 'The installer did not finish' }
if ((Installed) -notlike '0.0.1*') { throw "Unexpected version $(Installed)" }
for ($i = 0; $i -lt 30 -and -not (WindowOpen); $i++) { Start-Sleep 1 }
if (-not (WindowOpen)) { throw 'The window did not open' }
for ($i = 0; $i -lt 210 -and (Installed) -notlike '0.0.2*'; $i++) { Start-Sleep 2 }
if ((Installed) -notlike '0.0.2*') { & $cli status | Out-Host; throw 'RemoteApp did not update itself' }
for ($i = 0; $i -lt 60 -and -not (WindowOpen); $i++) { Start-Sleep 1 }
if (-not (WindowOpen)) { throw 'The window did not open again' }
Stop-Process $server.Id
Write-Host 'PASS: updated by itself and opened the window again'
