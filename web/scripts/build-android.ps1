param(
    [string] $JdkHome = $env:JAVA_HOME,
    [string] $BuildRoot,
    [switch] $Offline,
    [switch] $VisionPilot,
    # Test fixtures are synthetic and can only be packaged in the isolated Vision debug APK.
    [ValidateSet('empty','visible','crossing','bundle','uncertain','visible_unassigned','unregistered','error','cancelled','mixed')]
    [string] $Cam05TestFixture,
    [string] $Cam05CoreLibrary,
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string] $Cam05NdkVersion,
    [switch] $Release,
    [switch] $UnsignedRelease,
    [string] $Keystore,
    [string] $FirebaseConfig,
    [switch] $GoogleDriveBackup,
    [switch] $Score06Beta,
    [string] $Score06RegistrationLibrary,
    [string] $Score06OpenCvDir,
    [string] $Score06MavenRepo
)

$ErrorActionPreference = 'Stop'
if ($UnsignedRelease -and !$Release) { throw 'UnsignedRelease requires Release.' }
if ($VisionPilot -and $Release) { throw 'VisionPilot is only available for the debug APK. Release already includes Vision.' }
$cam05Test = [bool]$Cam05TestFixture
$cam05Enabled = $cam05Test -or [bool]$Cam05CoreLibrary -or $Score06Beta
if ($Score06Beta) {
    if ((!$VisionPilot -and !$Release) -or $cam05Test -or $Cam05CoreLibrary -or
        ($VisionPilot -and ($FirebaseConfig -or $GoogleDriveBackup -or $Keystore))) {
        throw 'Score06 requires Release or isolated VisionPilot without fixtures or another engine.'
    }
    if (!$Cam05NdkVersion -or !$Score06RegistrationLibrary -or !$Score06OpenCvDir) {
        throw 'Specify -Cam05NdkVersion, -Score06RegistrationLibrary (ARM64 PIC libcam05_core.a) and -Score06OpenCvDir (OpenCV 4.12.0 Android sdk/native/jni).'
    }
    $Score06RegistrationLibrary = (Resolve-Path -LiteralPath $Score06RegistrationLibrary).Path
    $Score06OpenCvDir = (Resolve-Path -LiteralPath $Score06OpenCvDir).Path.Replace('\', '/')
    if ([IO.Path]::GetFileName($Score06RegistrationLibrary) -cne 'libcam05_core.a' -or
        !(Test-Path -LiteralPath $Score06RegistrationLibrary -PathType Leaf) -or
        $Score06OpenCvDir -match "['`r`n]" -or !(Test-Path -LiteralPath "$Score06OpenCvDir/OpenCVConfig.cmake" -PathType Leaf)) {
        throw 'Expected libcam05_core.a and an Android OpenCVConfig.cmake directory.'
    }
    # Staging copies a single file. Thin archives would lose their object files.
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Score06RegistrationLibrary))
    try {
        if ([Text.Encoding]::ASCII.GetString($reader.ReadBytes(8)) -cne "!<arch>`n") {
            throw 'Score06 requires a self-contained static archive, not a shared library or thin archive.'
        }
    } finally { $reader.Dispose() }
    foreach ($module in 'core', 'imgproc') {
        if (!(Test-Path -LiteralPath "$Score06OpenCvDir/../staticlibs/arm64-v8a/libopencv_$module.a" -PathType Leaf)) {
            throw "Missing OpenCV Android ARM64 static library: libopencv_$module.a"
        }
    }
} elseif ($Score06RegistrationLibrary -or $Score06OpenCvDir -or $Score06MavenRepo) {
    throw 'Score06 inputs require -Score06Beta.'
}
if ($cam05Test -and (!$VisionPilot -or $Release)) { throw 'Synthetic CAM-05 fixtures require the isolated VisionPilot debug APK.' }
if ($Cam05CoreLibrary -and !($VisionPilot -or $Release)) { throw 'Real CAM-05 requires VisionPilot debug or the standard Release APK.' }
if ($Cam05CoreLibrary -and !$Cam05NdkVersion) { throw 'Specify -Cam05NdkVersion using the exact installed NDK revision used for the real core.' }
if ($cam05Test -and $Cam05CoreLibrary) { throw 'Choose a synthetic CAM-05 test fixture or the real core library.' }
if ($cam05Test) { $Cam05TestFixture = $Cam05TestFixture.ToLowerInvariant() }
if ($Cam05CoreLibrary) {
    $Cam05CoreLibrary = (Resolve-Path -LiteralPath $Cam05CoreLibrary).Path
    if (!(Test-Path -LiteralPath $Cam05CoreLibrary -PathType Leaf) -or
        [IO.Path]::GetFileName($Cam05CoreLibrary) -cne 'libcam05_core.so') {
        throw 'Pass the ABI 1 arm64-v8a libcam05_core.so from the native core port.'
    }
}
# The production APK includes Vision; its training preference remains off by default.
$visionEnabled = [bool]($VisionPilot -or $Release)
$webRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $webRoot
$windowsHost = [IO.Path]::DirectorySeparatorChar -eq '\'
$configPath = Join-Path $repoRoot '.tools/android-toolchain.json'
if ($VisionPilot -and !(Test-Path -LiteralPath $configPath)) {
    if (!$env:ANDROID_HOME -or !$env:GRADLE_USER_HOME) {
        throw 'Vision pilot requires ANDROID_HOME and an approved GRADLE_USER_HOME, or .tools/android-toolchain.json.'
    }
    $toolchain = @{ ToolchainRoot = [IO.Path]::GetTempPath(); SdkRoot = $env:ANDROID_HOME; GradleUserHome = $env:GRADLE_USER_HOME }
} else {
    $toolchain = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
}
if ($Cam05NdkVersion) {
    $ndkProperties = Join-Path $toolchain.SdkRoot "ndk/$Cam05NdkVersion/source.properties"
    if (!(Test-Path -LiteralPath $ndkProperties -PathType Leaf) -or
        !(Get-Content -LiteralPath $ndkProperties | Where-Object { $_ -match ('^\s*Pkg\.Revision\s*=\s*' + [regex]::Escape($Cam05NdkVersion) + '\s*$') })) {
        throw 'The specified CAM-05 NDK revision is not installed in the selected Android SDK.'
    }
}
$toolchainRoot = [IO.Path]::GetFullPath($toolchain.ToolchainRoot)
$mirrorName = if ($Release) { 'release-apk-web-vision' } else { 'pilot-apk-web' }
# Use a fresh release mirror for native CAM-05 so Gradle and generated sources cannot inherit a stale pilot or fixture.
if ($Release -and $cam05Enabled) { $mirrorName += '-cam05-' + [guid]::NewGuid().ToString('N') }
if ($VisionPilot) {
    $Offline = $true
    $scratchRoot = if ($env:XDG_CACHE_HOME) { $env:XDG_CACHE_HOME } else { [IO.Path]::GetTempPath() }
    $mirrorName = 'pilot-apk-web-vision-' + [guid]::NewGuid().ToString('N')
}
if ($FirebaseConfig) { $mirrorName += '-push' }
if ($GoogleDriveBackup) {
    if (!$Release) { throw 'Google Drive backup is configured for the production application ID.' }
    $mirrorName += '-drive'
}
$mirrorRoot = if ($VisionPilot) { [IO.Path]::GetFullPath($scratchRoot).TrimEnd([IO.Path]::DirectorySeparatorChar) }
elseif ($BuildRoot) { [IO.Path]::GetFullPath($BuildRoot).TrimEnd([IO.Path]::DirectorySeparatorChar) }
else { $toolchainRoot }
$mirror = [IO.Path]::GetFullPath((Join-Path $mirrorRoot $mirrorName))
if (!$mirror.StartsWith($mirrorRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or
    $mirror -match '[^\x00-\x7F]' -or $mirror -eq $webRoot) {
    throw 'The pilot build needs a dedicated ASCII directory in the Android toolchain.'
}
if ((Test-Path -LiteralPath $mirror) -and (Get-Item -LiteralPath $mirror).LinkType) {
    throw 'The pilot build directory must not be a link.'
}

$localJdkDirectory = Join-Path $toolchainRoot 'pilot-apk-jdk21'
$localJdk = Get-ChildItem -LiteralPath $localJdkDirectory -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
if (!$PSBoundParameters.ContainsKey('JdkHome') -and $localJdk) { $JdkHome = $localJdk.FullName }
$javaBin = if ($windowsHost) { 'bin/java.exe' } else { 'bin/java' }
if (!$JdkHome -or !(Test-Path -LiteralPath (Join-Path $JdkHome $javaBin))) {
    throw 'Capacitor 8 requires JDK 21. Set JAVA_HOME or pass -JdkHome.'
}
$javaVersion = & (Join-Path $JdkHome $javaBin) -version 2>&1
if (!($javaVersion -match 'version "21(?:\.|\")')) { throw 'This build requires JDK 21.' }

$nativeSource = Join-Path $webRoot 'native/android'
if ($visionEnabled) {
    New-Item -ItemType Directory -Path $mirror -Force | Out-Null
    $classes = Join-Path $mirror ('vision-jvm-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $classes | Out-Null
    $javac = Join-Path $JdkHome $(if ($windowsHost) { 'bin/javac.exe' } else { 'bin/javac' })
    Push-Location -LiteralPath $nativeSource
    try {
        & $javac -d $classes 'VisionFaceEngine.java' 'tests/VisionFaceEngineTest.java'
        if ($LASTEXITCODE) { throw 'Could not compile the JVM engine checks.' }
        & (Join-Path $JdkHome $javaBin) -cp $classes app.fableshot.android.webpilot.VisionFaceEngineTest
        if ($LASTEXITCODE) { throw 'Vision engine synthetic checks failed.' }
        if ($cam05Enabled) {
            & $javac -d $classes 'Cam05Raster.java' 'tests/Cam05RasterTest.java'
            if ($LASTEXITCODE) { throw 'Could not compile the CAM-05 raster checks.' }
            & (Join-Path $JdkHome $javaBin) -cp $classes app.fableshot.android.webpilot.Cam05RasterTest
            if ($LASTEXITCODE) { throw 'CAM-05 raster checks failed.' }
        }
    } finally {
        Pop-Location
        Remove-Item -LiteralPath $classes -Recurse -Force
    }
}
if ($VisionPilot -or $cam05Enabled) {
    $gradleBin = if ($windowsHost) { 'bin/gradle.bat' } else { 'bin/gradle' }
    $cached = Join-Path $toolchain.GradleUserHome 'wrapper/dists/gradle-8.14.3-bin'
    $pilotGradle = Get-ChildItem -LiteralPath $cached -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName "gradle-8.14.3/$gradleBin" } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$pilotGradle) { throw 'CAM-05 or Vision pilot requires an unpacked approved Gradle 8.14.3-bin in the wrapper cache.' }
}
if ($VisionPilot) {
    New-Item -ItemType Directory -Path $mirror -Force | Out-Null
    foreach ($inputName in @('src','public','scripts','index.html','package.json','package-lock.json','capacitor.config.json','tsconfig.json','vite.config.mjs')) {
        Copy-Item -Recurse -LiteralPath (Join-Path $webRoot $inputName) -Destination $mirror
    }
    $modules = Join-Path $webRoot 'node_modules'
    if (Test-Path -LiteralPath (Join-Path $modules '@capacitor/cli/bin/capacitor')) {
        $stagedModules = Join-Path $mirror 'node_modules'
        if ($windowsHost) {
            & robocopy.exe $modules $stagedModules /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
            if ($LASTEXITCODE -gt 7) { throw 'Could not stage installed web dependencies.' }
        } else {
            & cp -a -- $modules $stagedModules
            if ($LASTEXITCODE) { throw 'Could not stage installed web dependencies.' }
        }
    } else {
        Push-Location -LiteralPath $mirror
        try {
            $npmCli = Join-Path $repoRoot '.tools/web-npm/package/bin/npm-cli.js'
            $ciArgs = @('ci','--offline','--no-audit','--no-fund','--ignore-scripts')
            if (Test-Path -LiteralPath $npmCli) { & node $npmCli @ciArgs } else { & npm @ciArgs }
            if ($LASTEXITCODE) { throw 'Vision pilot requires installed dependencies or a populated offline npm cache.' }
        } finally { Pop-Location }
    }
    $webRoot = $mirror
}
Push-Location -LiteralPath $webRoot
$previousVisionFlag = $env:VITE_FABLESHOT_VISION
try {
    $env:VITE_FABLESHOT_VISION = if ($visionEnabled) { '1' } else { '0' }
    $bundledNpm = Join-Path $repoRoot '.tools/web-npm/package/bin/npm-cli.js'
    if (Test-Path -LiteralPath $bundledNpm) { & node $bundledNpm run build }
    else { & npm run build }
    if ($LASTEXITCODE) { throw 'Could not build the current web client for Android.' }
} finally {
    $env:VITE_FABLESHOT_VISION = $previousVisionFlag
    Pop-Location
}

$dist = Join-Path $webRoot 'dist'
$cliRelative = 'node_modules/@capacitor/cli/bin/capacitor'
if (!(Test-Path -LiteralPath (Join-Path $dist 'index.html')) -or
    !(Test-Path -LiteralPath (Join-Path $webRoot $cliRelative))) {
    throw 'From web/, install dependencies with npm ci, then run npm run build.'
}
$package = Get-Content -Raw -LiteralPath (Join-Path $webRoot 'package.json') | ConvertFrom-Json
if ($package.version -notmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$') { throw 'Invalid web version.' }
$versionCode = $package.config.androidVersionCode
if ($versionCode -notmatch '^[1-9]\d{0,8}$') { throw 'Invalid Android build number.' }
$capConfig = Get-Content -Raw -LiteralPath (Join-Path $webRoot 'capacitor.config.json') | ConvertFrom-Json
if ($capConfig.appId -ne 'app.fableshot.android.webpilot' -or $capConfig.webDir -ne 'dist' -or $capConfig.server.url) {
    throw 'The pilot must use the isolated package ID and bundle the local web build.'
}
$utf8 = [Text.UTF8Encoding]::new($false)
if ($Release) {
    if (!$UnsignedRelease) {
        if (!$Keystore -or !(Test-Path -LiteralPath $Keystore -PathType Leaf) -or !$env:FABLESHOT_ANDROID_SIGNING_PASSWORD) {
            throw 'Release signing requires -Keystore and FABLESHOT_ANDROID_SIGNING_PASSWORD.'
        }
        $Keystore = (Resolve-Path -LiteralPath $Keystore).Path
    }
    $capConfig.appId = 'app.fableshot.android.react'
    $capConfig.appName = 'FableShot'
}
if ($FirebaseConfig) {
    $FirebaseConfig = (Resolve-Path -LiteralPath $FirebaseConfig).Path
    $firebase = Get-Content -Raw -LiteralPath $FirebaseConfig | ConvertFrom-Json
    if (!($firebase.client | Where-Object { $_.client_info.android_client_info.package_name -eq $capConfig.appId })) {
        throw 'Firebase configuration does not contain the Android application ID for this build.'
    }
}

New-Item -ItemType Directory -Path $mirror -Force | Out-Null
if (!$VisionPilot) {
    foreach ($dir in @('node_modules', 'dist')) {
        $destination = Join-Path $mirror $dir
        if ((Test-Path -LiteralPath $destination) -and (Get-Item -LiteralPath $destination).LinkType) {
            throw "Pilot mirror directory must not be a link: $dir"
        }
        $source = Join-Path $webRoot $dir
        $copyOptions = @('/MIR', '/XJ', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
        if ($dir -eq 'node_modules') {
            $nativeCache = '@capacitor\android\capacitor\build'
            $copyOptions += @('/XD', (Join-Path $source $nativeCache), (Join-Path $destination $nativeCache))
        }
        & robocopy.exe $source $destination @copyOptions
        if ($LASTEXITCODE -gt 7) { throw "Could not copy $dir into the pilot build." }
    }
    Copy-Item -LiteralPath (Join-Path $webRoot 'package.json') -Destination (Join-Path $mirror 'package.json') -Force
}
[IO.File]::WriteAllText((Join-Path $mirror 'capacitor.config.json'), ($capConfig | ConvertTo-Json -Depth 10), $utf8)

$env:JAVA_HOME = $JdkHome
$env:ANDROID_HOME = $toolchain.SdkRoot
$env:GRADLE_USER_HOME = if ($cam05Enabled) { Join-Path $mirror 'gradle-user' } else { $toolchain.GradleUserHome }
if ($cam05Enabled) { $env:GRADLE_RO_DEP_CACHE = Join-Path $toolchain.GradleUserHome 'caches' }
$env:ANDROID_USER_HOME = Join-Path $mirrorRoot 'android-user'
$shell = Join-Path $mirror 'android'
if ((Test-Path -LiteralPath $shell) -and (Get-Item -LiteralPath $shell).LinkType) {
    throw 'The generated Android project must not be a link.'
}
Push-Location -LiteralPath $mirror
try {
    if (!(Test-Path -LiteralPath (Join-Path $shell 'settings.gradle'))) {
        & node $cliRelative add android
        if ($LASTEXITCODE) { throw 'Could not generate the pilot Android shell.' }
    } else {
        & node $cliRelative sync android
        if ($LASTEXITCODE) { throw 'Could not bundle the web build in the pilot Android shell.' }
    }
} finally { Pop-Location }

# Maintained plugin sources belong only to the isolated Capacitor shell.
$nativeDestination = Join-Path $shell ('app/src/main/java/' + $capConfig.appId.Replace('.', '/'))
New-Item -ItemType Directory -Path $nativeDestination -Force | Out-Null
$nativeFiles = @('MainActivity.java', 'DocumentExportPlugin.java', 'PracticeTimerSoundPlugin.java', 'LocalRoomProbe.java', 'LocalRoomProbePlugin.java', 'LocalRoomSeriesStore.java')
if ($FirebaseConfig) { $nativeFiles += 'ReleasePushPlugin.java' }
if ($GoogleDriveBackup) { $nativeFiles += 'DriveAuthorizationPlugin.java' }
if ($visionEnabled) {
    $nativeFiles += @('FableShotVisionPlugin.java', 'VisionCameraView.java', 'VisionFrameCapture.java', 'VisionFaceEngine.java',
        'Cam05Native.java', 'Cam05Raster.java', 'Cam05Result.java')
}
foreach ($file in $nativeFiles) {
    $source = Join-Path $nativeSource $file
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing pilot native source: $file" }
    $java = [IO.File]::ReadAllText($source).Replace('package app.fableshot.android.webpilot;', "package $($capConfig.appId);")
    if ($FirebaseConfig -and $file -eq 'MainActivity.java') {
        $java = $java.Replace('registerPlugin(AndroidUpdatesPlugin.class);', "registerPlugin(AndroidUpdatesPlugin.class);`n        registerPlugin(ReleasePushPlugin.class);")
    }
    if ($GoogleDriveBackup -and $file -eq 'MainActivity.java') {
        $java = $java.Replace('registerPlugin(AndroidUpdatesPlugin.class);', "registerPlugin(AndroidUpdatesPlugin.class);`n        registerPlugin(DriveAuthorizationPlugin.class);")
    }
    if ($visionEnabled -and $file -eq 'MainActivity.java') {
        $anchor = 'registerPlugin(AndroidUpdatesPlugin.class);'
        if (!$java.Contains($anchor)) { throw 'Could not register the Vision pilot plugin in MainActivity.' }
        $java = $java.Replace($anchor, "$anchor`n        registerPlugin(FableShotVisionPlugin.class);")
    }
    [IO.File]::WriteAllText((Join-Path $nativeDestination $file), $java, $utf8)
}
if ($visionEnabled) {
    $cam05Flag = ($cam05Enabled -and !$Score06Beta).ToString().ToLowerInvariant()
    $score06Flag = $Score06Beta.IsPresent.ToString().ToLowerInvariant()
    $cam05TestFlag = $cam05Test.ToString().ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $nativeDestination 'Cam05Build.java'), @"
package $($capConfig.appId);
final class Cam05Build {
    static final boolean SCORE06 = $score06Flag;
    static final boolean ENABLED = $cam05Flag;
    static final boolean TEST = $cam05TestFlag;
}
"@, $utf8)
}
if ($cam05Enabled) {
    $cam05Destination = Join-Path $shell 'app/src/main/cpp'
    New-Item -ItemType Directory -Path $cam05Destination -Force | Out-Null
    $core = Join-Path $repoRoot 'vision-lab/ports/cam05-core'
    if (!$Score06Beta) {
        Copy-Item -LiteralPath (Join-Path $core 'include/cam05_core_v1.h') -Destination $cam05Destination
    }
    foreach ($file in @('CMakeLists.txt', 'cam05_jni.cpp')) {
        Copy-Item -LiteralPath (Join-Path $nativeSource "cam05/$file") -Destination $cam05Destination
    }
    if ($Score06Beta) {
        foreach ($file in @('score06.hpp', 'score06.cpp', 'score06_registration.inc', 'score06_print.inc', 'score06_damage.inc')) {
            Copy-Item -LiteralPath (Join-Path $nativeSource "cam05/$file") -Destination $cam05Destination
        }
        Copy-Item -LiteralPath (Join-Path $repoRoot 'vision-lab/experiments/score06/visibility.cpp') -Destination $cam05Destination
        Copy-Item -LiteralPath $Score06RegistrationLibrary -Destination $cam05Destination
        foreach ($dir in @('src','include')) {
            $dest = Join-Path $cam05Destination "core/$dir"
            New-Item -ItemType Directory -Path $dest -Force | Out-Null
            Get-ChildItem -LiteralPath (Join-Path $core $dir) -File |
                Where-Object Extension -In '.hpp','.h' | Copy-Item -Destination $dest
        }
    } elseif ($cam05Test) {
        Copy-Item -LiteralPath (Join-Path $nativeSource 'cam05/cam05_test_backend.cpp') -Destination $cam05Destination
    } else {
        Copy-Item -LiteralPath $Cam05CoreLibrary -Destination $cam05Destination
    }
}
if ($VisionPilot) {
    $visionTestDestination = Join-Path $shell ('app/src/androidTest/java/' + $capConfig.appId.Replace('.', '/'))
    New-Item -ItemType Directory -Path $visionTestDestination -Force | Out-Null
    foreach ($testFile in @('VisionCameraViewTest.java', 'Cam05MobileTest.java')) {
        $visionTest = [IO.File]::ReadAllText((Join-Path $nativeSource "tests/$testFile")).Replace('package app.fableshot.android.webpilot;', "package $($capConfig.appId);")
        [IO.File]::WriteAllText((Join-Path $visionTestDestination $testFile), $visionTest, $utf8)
    }
}

[IO.File]::WriteAllText((Join-Path $shell 'local.properties'), ('sdk.dir=' + $toolchain.SdkRoot.Replace('\', '/') + "`n"), $utf8)

# Use the verified binary distribution of the exact version in the Capacitor template.
$wrapperPath = Join-Path $shell 'gradle/wrapper/gradle-wrapper.properties'
$wrapper = [IO.File]::ReadAllText($wrapperPath)
if ($wrapper -notmatch 'gradle-8\.14\.3-(?:all|bin)\.zip') { throw 'Unexpected Capacitor Gradle wrapper version.' }
$wrapper = $wrapper -replace 'gradle-8\.14\.3-all\.zip', 'gradle-8.14.3-bin.zip'
if ($wrapper -notmatch '(?m)^distributionSha256Sum=') {
    $wrapper = $wrapper.TrimEnd() + "`ndistributionSha256Sum=bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531`n"
}
[IO.File]::WriteAllText($wrapperPath, $wrapper, $utf8)

$appGradlePath = Join-Path $shell 'app/build.gradle'
$appGradle = [IO.File]::ReadAllText($appGradlePath)
$appGradle = $appGradle -replace '(?m)^[ \t]*versionName "[^"]+"', ('        versionName "' + $package.version + '"')
$appGradle = $appGradle -replace '(?m)^[ \t]*versionCode \d+', ('        versionCode ' + $versionCode)
if ($FirebaseConfig) {
    Copy-Item -LiteralPath $FirebaseConfig -Destination (Join-Path $shell 'app/google-services.json') -Force
    if (!$appGradle.Contains('com.google.firebase:firebase-messaging')) {
        $appGradle += "`ndependencies { implementation 'com.google.firebase:firebase-messaging:25.1.3' }`n"
    }
    if (!$appGradle.Contains('com.google.android.gms:play-services-base')) {
        $appGradle += "`ndependencies { implementation 'com.google.android.gms:play-services-base:18.9.0' }`n"
    }
}
if ($GoogleDriveBackup -and !$appGradle.Contains('com.google.android.gms:play-services-auth:')) {
    $appGradle += "`ndependencies { implementation 'com.google.android.gms:play-services-auth:22.0.0' }`n"
}
if ($Score06MavenRepo) {
    # Optional offline CameraX repository. Do not mix Gradle binary caches from different builds.
    $repo = Get-Item -LiteralPath $Score06MavenRepo
    if (!$repo.PSIsContainer -or $repo.LinkType) { throw 'Expected a local Maven repository.' }
    $env:FABLESHOT_SCORE06_MAVEN = $repo.FullName
    $appGradle += @"

repositories {
    maven { url = uri(System.getenv('FABLESHOT_SCORE06_MAVEN')) }
    exclusiveContent {
        forRepository { maven { url = uri(System.getenv('FABLESHOT_SCORE06_MAVEN')) } }
        filter { includeVersion 'androidx.lifecycle', 'lifecycle-livedata', '2.6.2' }
    }
}

"@
}
if ($visionEnabled -and !$appGradle.Contains('// FableShot Vision debug dependencies')) {
    $appGradle += @'

// FableShot Vision debug dependencies
android.defaultConfig.testInstrumentationRunner = 'androidx.test.runner.AndroidJUnitRunner'
dependencies {
    implementation 'androidx.camera:camera-camera2:1.4.2'
    implementation 'androidx.camera:camera-lifecycle:1.4.2'
    implementation 'androidx.camera:camera-view:1.4.2'
    androidTestImplementation 'androidx.test.ext:junit:1.2.1'
    androidTestImplementation 'androidx.test:runner:1.6.2'
}
'@
}
if ($cam05Enabled) {
    $ndkSetting = if ($Cam05NdkVersion) { "    ndkVersion '$Cam05NdkVersion'" } else { '' }
    $paperArgs = if ($Score06Beta) { ", '-DSCORE06_BETA=ON', '-DOpenCV_DIR=$Score06OpenCvDir'" } else { '' }
    $appGradle += @"

android {
$ndkSetting
    defaultConfig {
        ndk { abiFilters 'arm64-v8a' }
        externalNativeBuild {
            cmake { arguments '-DANDROID_STL=c++_shared', '-DCAM05_TEST_FIXTURE=$Cam05TestFixture'$paperArgs }
        }
    }
    externalNativeBuild {
        cmake {
            path 'src/main/cpp/CMakeLists.txt'
            version '3.22.1'
        }
    }
}

"@
}
[IO.File]::WriteAllText($appGradlePath, $appGradle, $utf8)

$iconDirectory = Join-Path $shell 'app/src/main/res/drawable-nodpi'
New-Item -ItemType Directory -Path $iconDirectory -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $nativeSource 'fableshot_icon.png') -Destination $iconDirectory -Force
$manifestPath = Join-Path $shell 'app/src/main/AndroidManifest.xml'
$manifest = [IO.File]::ReadAllText($manifestPath)
$manifest = $manifest.Replace('@mipmap/ic_launcher_round', '@drawable/fableshot_icon').Replace('@mipmap/ic_launcher', '@drawable/fableshot_icon').Replace('android:allowBackup="true"', 'android:allowBackup="false"')
if ($manifest -notmatch 'android.permission.WAKE_LOCK') {
    $manifest = $manifest.Replace('</manifest>', "    <uses-permission android:name=`"android.permission.WAKE_LOCK`" />`n</manifest>")
}
foreach ($permission in @('CAMERA', 'ACCESS_NETWORK_STATE')) {
    if (!$manifest.Contains("android.permission.$permission")) {
        $manifest = $manifest.Replace('</manifest>', "    <uses-permission android:name=`"android.permission.$permission`" />`n</manifest>")
    }
}
if (!$manifest.Contains('android.hardware.camera')) {
    $manifest = $manifest.Replace('</manifest>', "    <uses-feature android:name=`"android.hardware.camera`" android:required=`"false`" />`n</manifest>")
}
if ($FirebaseConfig -and !$manifest.Contains('.ReleasePushPlugin$MessageService')) {
    $manifest = $manifest.Replace('</application>', @'
        <meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />
        <meta-data android:name="firebase_analytics_collection_enabled" android:value="false" />
        <service android:name=".ReleasePushPlugin$MessageService" android:exported="false">
            <intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT" /></intent-filter>
        </service>
    </application>
'@)
    $manifest = $manifest.Replace('</manifest>', "    <uses-permission android:name=`"android.permission.POST_NOTIFICATIONS`" />`n</manifest>")
    $drawable = Join-Path $shell 'app/src/main/res/drawable'
    New-Item -ItemType Directory -Force -Path $drawable | Out-Null
    Copy-Item -LiteralPath (Join-Path $nativeSource 'fableshot_update_notification.xml') -Destination $drawable -Force
}
[IO.File]::WriteAllText($manifestPath, $manifest, $utf8)

Push-Location -LiteralPath $shell
try {
    $task = if ($Release) { ':app:assembleRelease' } else { ':app:assembleDebug' }
    $gradleTasks = @($task, '--console=plain', '--max-workers=2')
    if ($Offline) { $gradleTasks += '--offline' }
    if ($VisionPilot -or $cam05Enabled) {
        & $pilotGradle @gradleTasks '-Pandroid.builder.sdkDownload=false'
    } else { & ./gradlew.bat @gradleTasks }
    if ($LASTEXITCODE) { throw 'Pilot Android build failed.' }
} finally { Pop-Location }

$variant = if ($Release) { 'release' } else { 'debug' }
$expectedApk = if ($Release) { 'app-release-unsigned.apk' } else { 'app-debug.apk' }
$apkDir = Join-Path $shell "app/build/outputs/apk/$variant"
$metadata = Get-Content -Raw -LiteralPath (Join-Path $apkDir 'output-metadata.json') | ConvertFrom-Json
$element = $metadata.elements[0]
if ($metadata.applicationId -ne $capConfig.appId -or $element.versionName -ne $package.version -or $element.versionCode -ne $versionCode -or
    $metadata.elements.Count -ne 1 -or $element.outputFile -ne $expectedApk) {
    throw 'Unexpected APK metadata.'
}
$apk = Join-Path $apkDir $element.outputFile
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($apk)
try {
    if ($cam05Enabled -and !$archive.GetEntry('lib/arm64-v8a/libfableshot_cam05.so')) {
        throw 'APK is missing the CAM-05 JNI library.'
    }
    if ($Score06Beta) {
        if (!$archive.GetEntry('lib/arm64-v8a/libc++_shared.so')) {
            throw 'Score06 APK is missing the ARM64 shared C++ runtime.'
        }
        if ($archive.Entries.FullName -match '^lib/[^/]+/lib(cam05_core|opencv[^/]*)\.so$') {
            throw 'Score06 requires statically linked registration and OpenCV.'
        }
    }
    if ($Cam05CoreLibrary -and !$archive.GetEntry('lib/arm64-v8a/libcam05_core.so')) {
        throw 'APK is missing the supplied CAM-05 core library.'
    }
    foreach ($file in Get-ChildItem -LiteralPath $dist -Recurse -File) {
        $relative = $file.FullName.Substring($dist.Length + 1).Replace('\', '/')
        $entry = $archive.GetEntry("assets/public/$relative")
        if (!$entry) { throw "APK is missing web build asset: $relative" }
        $stream = $entry.Open()
        try { $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        if ($actual -ne (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash) {
            throw "APK web build asset differs from dist: $relative"
        }
    }
} finally { $archive.Dispose() }

$artifacts = if ($VisionPilot) { $mirror } else { Join-Path $repoRoot 'artifacts' }
New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
$outputName = if ($Score06Beta -and $Release -and !$UnsignedRelease) { "FableShot-android-$versionCode.apk" }
elseif ($Score06Beta -and $VisionPilot) { 'FableShot-Web-score06-pilot.apk' }
elseif ($cam05Test) { "FableShot-Web-cam05-test-$Cam05TestFixture.apk" }
elseif ($cam05Enabled -and $Release -and $UnsignedRelease) { 'FableShot-CAM05-unsigned.apk' }
elseif ($cam05Enabled -and $Release) { 'FableShot-CAM05.apk' }
elseif ($cam05Enabled) { 'FableShot-Web-cam05-core-pilot.apk' }
elseif ($UnsignedRelease) { 'FableShot-unsigned.apk' }
elseif ($Release) { 'FableShot.apk' }
elseif ($VisionPilot) { 'FableShot-Web-vision-pilot.apk' }
else { 'FableShot-Web-pilot.apk' }
$output = Join-Path $artifacts $outputName
if ($Release -and !$UnsignedRelease) {
    $buildTools = Join-Path $toolchain.SdkRoot 'build-tools/36.0.0'
    $aligned = Join-Path $apkDir 'app-release-aligned.apk'
    $signed = Join-Path $apkDir 'app-release-signed.apk'
    & (Join-Path $buildTools 'zipalign.exe') -P 16 -f 4 $apk $aligned
    if ($LASTEXITCODE) { throw 'Release alignment failed.' }
    & (Join-Path $buildTools 'apksigner.bat') sign --ks $Keystore --ks-key-alias fableshot --ks-pass env:FABLESHOT_ANDROID_SIGNING_PASSWORD --out $signed $aligned
    if ($LASTEXITCODE) { throw 'Release signing failed.' }
    & (Join-Path $buildTools 'apksigner.bat') verify --print-certs $signed
    if ($LASTEXITCODE) { throw 'Release signature verification failed.' }
    $apk = $signed
}
Copy-Item -LiteralPath $apk -Destination $output -Force
Write-Output "Verified $($metadata.applicationId) $($element.versionName): $output"
