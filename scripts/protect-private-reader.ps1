param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
$target=Get-Item -LiteralPath $Directory -Force
if(-not $target.PSIsContainer -or ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid private runtime directory'}
# EFS encrypts connection material on disk as well as the ordinary ACL protection.
# This is Windows-user protection; exported chat backups additionally use vault-only RSA/AES keys.
if(-not ($target.Attributes -band [IO.FileAttributes]::Encrypted)){
  & cipher.exe /E /A $target.FullName | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Windows EFS protection is unavailable'}
}
$target=Get-Item -LiteralPath $Directory -Force
if(-not ($target.Attributes -band [IO.FileAttributes]::Encrypted)){throw 'Windows EFS protection verification failed'}
