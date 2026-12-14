# Rebuild the existing host score API without patching the source or using Android.
param([Parameter(Mandatory)][string]$Tools, [Parameter(Mandatory)][string]$Out,
      [string]$MSVC='C:/Program Files/Microsoft Visual Studio/18/Community/VC/Tools/MSVC/14.44.35207',
      [string]$SDK='C:/Program Files (x86)/Windows Kits/10', [string]$Version='10.0.26100.0')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$vc="$MSVC/bin/HostX64/x64"
$bin="$SDK/bin/$Version/x64"
$inc="$SDK/Include/$Version"
$cv="$Tools/win-opencv/opencv/build"
$cm="$Tools/win-tools/cmake/bin"
$env:PATH="$vc;$bin;$cv/x64/vc16/bin;$cm;$env:PATH"
$env:INCLUDE="$MSVC/include;$inc/ucrt;$inc/shared;$inc/um;$inc/winrt"
$env:LIB="$MSVC/lib/x64;$SDK/Lib/$Version/ucrt/x64;$SDK/Lib/$Version/um/x64"
# CMake's compiler probes on Windows may not handle a non-ASCII checkout.
$temp=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N').Substring(0,8))
$build="$temp/build"
New-Item -ItemType Directory -Path $temp -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath "$PSScriptRoot/../../ports/cam05-core" -Destination "$temp/core" -Recurse
& "$cm/cmake.exe" -G Ninja -S "$temp/core" -B $build "-DCMAKE_C_COMPILER=$vc/cl.exe" "-DCMAKE_CXX_COMPILER=$vc/cl.exe" "-DCMAKE_RC_COMPILER=$bin/rc.exe" "-DCMAKE_MT=$bin/mt.exe" "-DCMAKE_MAKE_PROGRAM=$Tools/win-tools/ninja/ninja.exe" "-DOpenCV_DIR=$cv" -DCMAKE_BUILD_TYPE=Release -DCAM05_WITH_OPENCV=ON -DBUILD_TESTING=ON
& "$cm/cmake.exe" --build $build --parallel 4
& "$cm/ctest.exe" --test-dir $build --output-on-failure
New-Item -ItemType Directory -Force -Path $Out | Out-Null
Copy-Item -LiteralPath "$build/cam05_replay.exe" -Destination $Out
