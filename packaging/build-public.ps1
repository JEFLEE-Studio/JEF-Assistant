param([string]$NodePath='')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
if(!$NodePath){$NodePath=(Get-Command node.exe -ErrorAction Stop).Source}
if([int]((& $NodePath --version).TrimStart('v').Split('.')[0]) -lt 24){throw 'Use Node.js 24 or newer.'}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if(!(Test-Path -LiteralPath $compiler)){throw '.NET Framework C# compiler is missing.'}
$cache=Join-Path $root '.build-cache'
$output=Join-Path $root ('build/'+[DateTime]::Now.ToString('yyyyMMdd-HHmmss'))
$payload=Join-Path $output 'app'
$release=Join-Path $root 'release'
New-Item -ItemType Directory -Force $cache,$payload,$release | Out-Null
function Restore-NuGet([string]$Name,[string]$Version){
 $destination=Join-Path $cache ($Name+'-'+$Version)
 if(!(Test-Path -LiteralPath $destination)){
  $zip=$destination+'.zip'
  Invoke-WebRequest -Uri ('https://api.nuget.org/v3-flatcontainer/'+$Name+'/'+$Version+'/'+$Name+'.'+$Version+'.nupkg') -OutFile $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $destination
 }
 return $destination
}
$webview=Restore-NuGet 'microsoft.web.webview2' '1.0.2903.40'
$trace=Restore-NuGet 'microsoft.diagnostics.tracing.traceevent' '2.0.70'
$unsafe=Restore-NuGet 'system.runtime.compilerservices.unsafe' '6.0.0'
foreach($name in @('server.mjs','collector.ps1','distribution-runtime.mjs','distribution-config.json','package.json','package-lock.json','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md')){Copy-Item -LiteralPath (Join-Path $root $name) -Destination $payload}
foreach($name in @('src','public','assets','scripts','licenses','vendor','.meeting-runtime')){if(Test-Path -LiteralPath (Join-Path $root $name)){Copy-Item -LiteralPath (Join-Path $root $name) -Destination $payload -Recurse}}
New-Item -ItemType Directory -Force (Join-Path $payload 'runtime'),(Join-Path $payload 'licenses') | Out-Null
Copy-Item -LiteralPath $NodePath -Destination (Join-Path $payload 'runtime/node.exe')
Copy-Item -LiteralPath (Join-Path $root 'assets/pulse.ico') -Destination $payload
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'licenses/NODE-LICENSE.txt') -Destination (Join-Path $payload 'licenses')
& npm.cmd ci --omit=dev --ignore-scripts --prefix $payload --cache (Join-Path $cache 'npm') --no-audit --no-fund
if($LASTEXITCODE -ne 0){throw 'Runtime dependency install failed.'}
foreach($name in @('Microsoft.Web.WebView2.Core','Microsoft.Web.WebView2.WinForms')){Copy-Item -LiteralPath (Join-Path $webview ('lib/net462/'+$name+'.dll')) -Destination $payload}
Copy-Item -LiteralPath (Join-Path $webview 'runtimes/win-x64/native/WebView2Loader.dll') -Destination $payload
Get-ChildItem -LiteralPath (Join-Path $trace 'lib/net45') -Filter '*.dll' | Copy-Item -Destination $payload
Copy-Item -LiteralPath (Join-Path $unsafe 'lib/netstandard2.0/System.Runtime.CompilerServices.Unsafe.dll') -Destination $payload
Copy-Item -LiteralPath (Join-Path $webview 'LICENSE.txt') -Destination (Join-Path $payload 'licenses/WebView2-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'licenses/TRACEEVENT-LICENSE.txt') -Destination (Join-Path $payload 'licenses')
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 ('/win32icon:'+(Join-Path $payload 'pulse.ico')) ('/out:'+(Join-Path $payload 'Pulse.App.exe')) /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll ('/r:'+(Join-Path $payload 'Microsoft.Web.WebView2.Core.dll')) ('/r:'+(Join-Path $payload 'Microsoft.Web.WebView2.WinForms.dll')) (Join-Path $PSScriptRoot 'Desktop.cs')
if($LASTEXITCODE -ne 0){throw 'Desktop compilation failed.'}
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 ('/out:'+(Join-Path $payload 'Pulse.Network.exe')) /r:System.Web.Extensions.dll ('/r:'+(Join-Path $payload 'Microsoft.Diagnostics.Tracing.TraceEvent.dll')) ('/r:'+(Join-Path $payload 'Microsoft.Diagnostics.FastSerialization.dll')) (Join-Path $root 'src/NetworkApps.cs') (Join-Path $PSScriptRoot 'NetworkHost.cs')
if($LASTEXITCODE -ne 0){throw 'Network helper compilation failed.'}
$stub=Join-Path $output 'bootstrap.exe'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 ('/win32icon:'+(Join-Path $payload 'pulse.ico')) ('/out:'+$stub) /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll (Join-Path $PSScriptRoot 'Bootstrap.cs')
if($LASTEXITCODE -ne 0){throw 'Bootstrap compilation failed.'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=Join-Path $output 'payload.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($payload,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
$sha=[Security.Cryptography.SHA256]::Create();$input=[IO.File]::OpenRead($zip)
try{$digest=$sha.ComputeHash($input)}finally{$input.Dispose();$sha.Dispose()}
$version=(Get-Content -Raw -Encoding UTF8 (Join-Path $root 'package.json') | ConvertFrom-Json).version
$exe=Join-Path $release ('JEF-Assistant-'+$version+'-win-x64.exe')
$outputStream=[IO.File]::Create($exe)
try{foreach($part in @($stub,$zip)){$input=[IO.File]::OpenRead($part);try{if($part -eq $zip){$offset=$outputStream.Position};$input.CopyTo($outputStream)}finally{$input.Dispose()}};$writer=[IO.BinaryWriter]::new($outputStream);$writer.Write([Text.Encoding]::ASCII.GetBytes('PLSPKG01'));$writer.Write([long]$offset);$writer.Write([long](Get-Item -LiteralPath $zip).Length);$writer.Write([byte[]]$digest);$writer.Flush()}finally{$outputStream.Dispose()}
Get-FileHash -LiteralPath $exe -Algorithm SHA256
