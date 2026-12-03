param(
    [Parameter(Mandatory)] [string] $Jdk,
    [string] $Sdk = (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
)

$ErrorActionPreference = 'Stop'
$tools = Join-Path $Sdk 'build-tools\36.0.0'
$android = Join-Path $Sdk 'platforms\android-36\android.jar'
$java = Join-Path $Jdk 'bin\java.exe'
$signing = Join-Path $env:LOCALAPPDATA 'TabInk'
$work = Join-Path $signing 'recordly-build'
$classes = Join-Path $work 'classes'
$dex = Join-Path $work 'dex'
$apk = Join-Path $PSScriptRoot 'Recordly Tablet Pen.apk'

function Run([string] $App, [string[]] $Arguments) {
    & $App @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $App -Leaf) failed with exit code $LASTEXITCODE" }
}

New-Item -ItemType Directory -Force -Path $classes,$dex | Out-Null
$sources = (Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -Filter '*.java').FullName
Run (Join-Path $Jdk 'bin\javac.exe') (@('--release','8','-encoding','UTF-8','-classpath',$android,'-d',$classes) + $sources)
$classFiles = (Get-ChildItem -LiteralPath $classes -Recurse -Filter '*.class').FullName
Run $java (@('-cp',(Join-Path $tools 'lib\d8.jar'),'com.android.tools.r8.D8','--min-api','26','--lib',$android,'--output',$dex) + $classFiles)

$base = Join-Path $work 'base.apk'
$aligned = Join-Path $work 'aligned.apk'
Run (Join-Path $tools 'aapt2.exe') @('link','-o',$base,'--manifest',(Join-Path $PSScriptRoot 'AndroidManifest.xml'),'-I',$android)
Run (Join-Path $Jdk 'bin\jar.exe') @('uf',$base,'-C',$dex,'classes.dex')
Run (Join-Path $tools 'zipalign.exe') @('-f','4',$base,$aligned)

$key = Join-Path $signing 'chrome-ink.p12'
if (!(Test-Path -LiteralPath $key)) {
    Run (Join-Path $Jdk 'bin\keytool.exe') @('-genkeypair','-noprompt','-keystore',$key,'-storepass','android','-keypass','android','-alias','chromeink','-keyalg','RSA','-keysize','2048','-validity','10000','-dname','CN=Chrome Ink Local Build')
}
$signer = Join-Path $tools 'lib\apksigner.jar'
Run $java @('-jar',$signer,'sign','--ks',$key,'--ks-pass','pass:android','--key-pass','pass:android','--out',$apk,$aligned)
Run $java @('-jar',$signer,'verify','--verbose',$apk)
