# Build a portable Windows release from an explicit list of files.
param(
    [Parameter(Mandatory=$true)][string]$NodeExe,
    [Parameter(Mandatory=$true)][string]$OutDir
)
$ErrorActionPreference='Stop'
$nodePath=(Resolve-Path -LiteralPath $NodeExe).Path
$root=$PSScriptRoot
$out=[IO.Path]::GetFullPath($OutDir)
if(Test-Path -LiteralPath $out){throw 'Use a new empty destination path that does not yet exist.'}
function Assert-FileHash([string]$Path,[string]$Expected){
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash -ne $Expected){throw "Unexpected SHA-256: $([IO.Path]::GetFileName($Path))"}
}
Assert-FileHash $nodePath '48D1892809AC34D21AED7B21B3FBF6D6A4273B34A6637215E02F2D8FCEFCB38E'
Assert-FileHash "$root\app\qrcode.js" '79EC86F82856005B1C887905CFCCFCFBEC3821CA61C7FD5A952FAA5F778F791C'
$buildDir=Join-Path $out 'build'
$release=Join-Path $out '모임체크'
$app=Join-Path $release '작업자료\app'
$runtime=Join-Path $release '작업자료\runtime'
$licenses=Join-Path $release '작업자료\licenses'
foreach ($dir in @($app,$runtime,$licenses,$buildDir)) { [void][IO.Directory]::CreateDirectory($dir) }
& "$root\windows\compile.ps1" -OutputFolder $buildDir
Copy-Item -LiteralPath "$buildDir\MoimCheck.exe" -Destination "$release\모임체크.exe"
Copy-Item -LiteralPath "$buildDir\Ocr.exe" -Destination $app
Copy-Item -LiteralPath "$root\사용방법.txt" -Destination $release
Copy-Item -LiteralPath $nodePath -Destination "$runtime\node.exe"
foreach($name in @('index.html','admin.js','style.css','server.cjs','phone.html','excel.cjs','qrcode.js')){
    Copy-Item -LiteralPath "$root\app\$name" -Destination $app
}
foreach($name in @('qrcode-generator-LICENSE.txt','NODE-LICENSE.txt')){
    Copy-Item -LiteralPath "$root\licenses\$name" -Destination $licenses
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=Join-Path $out '모임체크.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($release,$zip,[IO.Compression.CompressionLevel]::Optimal,$false,[Text.Encoding]::UTF8)
Get-FileHash -LiteralPath $zip -Algorithm SHA256
