param([switch]$Monitor,[switch]$Elevated,[string]$DataDirectory='',[string]$NodeExecutable='',[string]$ExpectedSid='',[string]$WebConfigBase64='')
$ErrorActionPreference='Stop'
$jefRoot=Split-Path $PSScriptRoot -Parent
$jefIdentity=[Security.Principal.WindowsIdentity]::GetCurrent()
$jefPrincipal=[Security.Principal.WindowsPrincipal]::new($jefIdentity)
$jefAdmin=$jefPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if(!$DataDirectory -and $env:PULSE_DATA_DIR){$DataDirectory=$env:PULSE_DATA_DIR}
function Write-JefSetupFailure([string]$Step,[string]$Reason){
    try {
        $jefData=if($DataDirectory){[IO.Path]::GetFullPath($DataDirectory)}else{$jefRoot}
        $jefStatusFolder=Join-Path $jefData '.jef-wechat'
        New-Item -ItemType Directory -Path $jefStatusFolder -Force | Out-Null
        if((Get-Item -LiteralPath $jefStatusFolder).Attributes -band [IO.FileAttributes]::ReparsePoint){return}
        $jefTime=[DateTime]::UtcNow.ToString('o')
        $jefStatus=@{version=1;startedAt=$jefTime;updatedAt=$jefTime;step=$Step;state='failed';reason=$Reason;history=@()}
        [IO.File]::WriteAllText((Join-Path $jefStatusFolder 'setup-status.json'),($jefStatus | ConvertTo-Json -Depth 3),[Text.UTF8Encoding]::new($false))
    } catch {}
}
if(!$ExpectedSid){$ExpectedSid=$jefIdentity.User.Value}
if($ExpectedSid -ne $jefIdentity.User.Value){
    Write-JefSetupFailure 'elevation' 'wrong_windows_user'
    Write-Host 'Please elevate using the same Windows account as JEF assistant.'
    exit 1
}
# Resolve the current user's runtime before elevation can change PATH or profile.
if(!$NodeExecutable){$NodeExecutable=Join-Path $jefRoot 'runtime/node.exe'}
if(!$NodeExecutable){
    $jefNodeCommand=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $NodeExecutable=if($jefNodeCommand){$jefNodeCommand.Source}else{Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'}
}
if(!(Test-Path -LiteralPath $NodeExecutable -PathType Leaf)){
    Write-JefSetupFailure 'node' 'node_unavailable'
    Write-Host 'Node.js was not found. Open JEF assistant and try again.'
    exit 1
}
if(!$jefAdmin){
    if($Elevated){Write-JefSetupFailure 'elevation' 'permissions';Write-Host 'Administrator access was not granted.';exit 1}
    $jefArgs=@('-NoProfile','-ExecutionPolicy','Bypass','-File',('"'+$PSCommandPath+'"'),'-Elevated')
    $jefArgs+=@('-NodeExecutable',('"'+$NodeExecutable+'"'),'-ExpectedSid',('"'+$ExpectedSid+'"'))
    if($DataDirectory){$jefArgs+=@('-DataDirectory',('"'+$DataDirectory+'"'))}
    if($Monitor){$jefArgs+='-Monitor'}
    if($WebConfigBase64){if($WebConfigBase64 -notmatch '^[A-Za-z0-9+/=]+$'){throw 'Invalid connection request'};$jefArgs+=@('-WebConfigBase64',$WebConfigBase64)}
    try {
        $jefProcess=Start-Process -FilePath (Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe') -ArgumentList $jefArgs -Verb RunAs -WindowStyle $(if($WebConfigBase64){'Hidden'}else{'Normal'}) -Wait -PassThru
        exit $jefProcess.ExitCode
    } catch {
        Write-JefSetupFailure 'elevation' 'elevation_cancelled'
        Write-Host 'The first connection needs administrator access. Run this shortcut again when ready.'
        exit 1
    }
}
if($DataDirectory){$env:PULSE_DATA_DIR=$DataDirectory}
if($WebConfigBase64){$env:JEF_SETUP_WEB_CONFIG=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($WebConfigBase64))}
Push-Location -LiteralPath $jefRoot
try {
    $jefScript=if($Monitor){'monitor-wechat-setup.mjs'}else{'configure-wechat.mjs'}
    & $NodeExecutable (Join-Path $PSScriptRoot $jefScript)
    $jefExitCode=$LASTEXITCODE
    if(!$WebConfigBase64){Read-Host 'Press Enter to close this window'}
    exit $jefExitCode
} finally {Pop-Location}
