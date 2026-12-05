param([ValidateSet('protect','unprotect')][string]$Operation)
$ErrorActionPreference='Stop'
try {
    Add-Type -AssemblyName System.Security
    $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())
    $entropy=[Text.Encoding]::UTF8.GetBytes('PULSE.CoolStart.v1')
    if($Operation -eq 'protect'){
        $outputBytes=[Security.Cryptography.ProtectedData]::Protect($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    } else {
        $encrypted=[Convert]::FromBase64String([Text.Encoding]::UTF8.GetString($inputBytes))
        $outputBytes=[Security.Cryptography.ProtectedData]::Unprotect($encrypted,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    }
    [Console]::Write([Convert]::ToBase64String($outputBytes))
} catch { exit 1 }
