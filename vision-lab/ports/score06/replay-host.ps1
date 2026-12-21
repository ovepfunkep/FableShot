# Offline Windows host check. Put the host JNI DLL in a dedicated ASCII Work folder.
param(
    [Parameter(Mandatory)][string]$Work,
    [Parameter(Mandatory)][string]$Jdk,
    [Parameter(Mandatory)][string]$AndroidJar,
    [Parameter(Mandatory)][string]$AndroidJson,
    [Parameter(Mandatory)][string]$CameraClasspath,
    [switch]$Shafts,
    [switch]$Profiles
)
$ErrorActionPreference='Stop'
$work=(Resolve-Path $Work).Path
if (!(Test-Path "$work/fableshot_cam05.dll")) { throw "Missing host DLL" }
$corpus=if($Shafts){'score06-shafts'}else{'score06-android46'}
$bridgeOptions=@()
if ($Shafts) { $bridgeOptions += '--shafts' }
if ($Profiles) { $corpus='score06-profiles'; $bridgeOptions=@('--profiles') }
$cp="$AndroidJar;$CameraClasspath"
$files=@('web/native/android/Cam05Raster.java','web/native/android/Cam05Native.java','web/native/android/VisionFrameCapture.java','web/native/android/Cam05Result.java','web/node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/JSObject.java')

& "$jdk/bin/javac.exe" -encoding UTF-8 -proc:none -d "$work/javac" -cp $cp @files
if($LASTEXITCODE){exit $LASTEXITCODE}
# Only platform wrappers are substituted. Android's SDK stub methods throw on the JVM.
$shellStubs=@{
'Rect'='package android.graphics; public class Rect {public int left,top,right,bottom; public Rect(int l,int t,int r,int b){left=l;top=t;right=r;bottom=b;}public int width(){return right-left;} public int height(){return bottom-top;}}'
'Uri'='package android.net; public abstract class Uri {public static Uri fromFile(java.io.File f){return new Uri(){public String toString(){return f.toURI().toString();}};}}'
'Handler'='package android.os; public class Handler {public Handler(Looper l){} public void removeCallbacks(Runnable r){} public boolean postDelayed(Runnable r,long delay){throw new UnsupportedOperationException();}}'
'Looper'='package android.os; public class Looper {public static Looper getMainLooper(){return new Looper();}}'
}
foreach($entry in $shellStubs.GetEnumerator()){Set-Content -Encoding utf8 -LiteralPath "$work/$($entry.Key).java" -Value $entry.Value}
$stubs=$shellStubs.Keys | ForEach-Object {"$work/$_.java"}
$rcp="$work/javac;$AndroidJson;$cp"
& "$jdk/bin/javac.exe" -encoding UTF-8 -proc:none -d "$work/javac" -cp $rcp @stubs vision-lab/ports/score06/Replay.java
if($LASTEXITCODE){exit $LASTEXITCODE}
& "$jdk/bin/java.exe" -Xcheck:jni "-Djava.library.path=$work" -cp $rcp app.fableshot.android.webpilot.Replay "vision-lab/.cam05-local/$corpus" *> "$work/replay.log"
$code=$LASTEXITCODE
Get-Content "$work/replay.log" -Tail 10
if($code){exit $code}
& node vision-lab/ports/score06/check-bridge.mjs @bridgeOptions
exit $LASTEXITCODE
