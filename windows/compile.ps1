param([Parameter(Mandatory=$true)][string]$OutputFolder)
$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($OutputFolder)
[void][IO.Directory]::CreateDirectory($target)
$cs = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $cs 'csc.exe'
$wm = Join-Path $env:SystemRoot 'System32\WinMetadata'
$refs = @('System.Runtime','System.Runtime.WindowsRuntime','System.Runtime.InteropServices.WindowsRuntime','System.Threading.Tasks','System.Collections','System.IO') | ForEach-Object {
    $dll=Join-Path $cs "$_.dll"
    if (Test-Path -LiteralPath $dll) { "/reference:$dll" }
}
$refs += @('Windows.Foundation','Windows.Graphics','Windows.Media','Windows.Globalization','Windows.Storage') | ForEach-Object { "/reference:$wm\$_.winmd" }
$refs += '/reference:System.Web.Extensions.dll'
& $csc /nologo /codepage:65001 /optimize+ /target:exe /platform:x64 "/out:$target\Ocr.exe" @refs "$PSScriptRoot\Ocr.cs"
if ($LASTEXITCODE) { throw 'OCR compile failed' }
& $csc /nologo /codepage:65001 /optimize+ /target:exe /platform:x64 /reference:System.Drawing.dll "/out:$target\Badge.exe" "$PSScriptRoot\Badge.cs"
if ($LASTEXITCODE) {throw 'Icon compile failed'}
& "$target\Badge.exe" "$target\badge.ico"
if ($LASTEXITCODE) {throw 'Icon generation failed'}
& $csc /nologo /codepage:65001 /optimize+ /target:winexe /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/win32icon:$target\badge.ico" "/out:$target\MoimCheck.exe" "$PSScriptRoot\Launcher.cs"
if ($LASTEXITCODE) {throw 'Launcher compile failed'}
