cmake_minimum_required(VERSION 3.18)
if(CMAKE_HOST_WIN32)
    foreach(CAM05_TOOL CMAKE_RC_COMPILER CMAKE_MT)
        if(DEFINED ${CAM05_TOOL})
            file(TO_CMAKE_PATH "${${CAM05_TOOL}}" CAM05_TOOL_PATH)
            set(${CAM05_TOOL} "${CAM05_TOOL_PATH}" CACHE FILEPATH "Windows SDK tool" FORCE)
        endif()
    endforeach()
endif()
if(POLICY CMP0141 AND CMAKE_C_COMPILER MATCHES "[/\\\\]cl\\.exe$")
    cmake_policy(SET CMP0141 NEW)
    if(NOT DEFINED CMAKE_MSVC_DEBUG_INFORMATION_FORMAT)
        # CMake's compiler probes run inside MXC. Embed debug information
        # instead of requiring a separate PDB server for these probes.
        set(CMAKE_MSVC_DEBUG_INFORMATION_FORMAT Embedded)
    endif()
endif()
project(cam05_core VERSION 1.0.0 LANGUAGES C CXX)

option(CAM05_WITH_OPENCV "Compile the CAM-05 OpenCV input and calibration stages" ON)
if(ANDROID AND NOT CMAKE_ANDROID_ARCH_ABI STREQUAL "arm64-v8a" AND NOT ANDROID_ABI STREQUAL "arm64-v8a")
    message(FATAL_ERROR "CAM-05 Android checkpoint targets arm64-v8a")
endif()
if(ANDROID AND NOT CAM05_WITH_OPENCV)
    message(FATAL_ERROR "Android requires CAM05_WITH_OPENCV")
endif()

set(CAM05_LIBRARY_TYPE STATIC)
if(ANDROID AND BUILD_SHARED_LIBS)
    set(CAM05_LIBRARY_TYPE SHARED)
endif()

add_library(cam05_core ${CAM05_LIBRARY_TYPE}
    src/abi.cpp
    src/kernels.cpp
    src/numeric.cpp
    kernels/contact_kernel.c
    kernels/strips.c
    kernels/track_kernel.c
)
add_library(cam05::core ALIAS cam05_core)
target_include_directories(cam05_core PUBLIC include PRIVATE src)
target_compile_features(cam05_core PUBLIC cxx_std_17 PRIVATE c_std_99)
set_target_properties(cam05_core PROPERTIES
    POSITION_INDEPENDENT_CODE ON
    C_VISIBILITY_PRESET hidden
    CXX_VISIBILITY_PRESET hidden
    VISIBILITY_INLINES_HIDDEN ON
)
if(ANDROID AND BUILD_SHARED_LIBS)
    # The Android package exports only the public ABI. Keep the C kernels hidden.
    set_target_properties(cam05_core PROPERTIES CXX_VISIBILITY_PRESET default)
    set(CAM05_EXPORT_MAP "${CMAKE_CURRENT_BINARY_DIR}/cam05.exports")
    file(GENERATE OUTPUT "${CAM05_EXPORT_MAP}" CONTENT [=[
{
    global:
        cam05_create;
        cam05_analyze;
        cam05_cancel;
        cam05_release_reply;
        cam05_destroy;
    local: *;
};
]=])
    target_link_options(cam05_core PRIVATE "LINKER:--no-undefined" "LINKER:--version-script=${CAM05_EXPORT_MAP}")
    set_property(TARGET cam05_core APPEND PROPERTY LINK_DEPENDS "${CAM05_EXPORT_MAP}")
endif()

function(cam05_strict_fp target)
    if(MSVC)
        target_compile_options(${target} PRIVATE /fp:strict)
    else()
        target_compile_options(${target} PRIVATE -fno-fast-math -ffp-contract=off)
    endif()
endfunction()
cam05_strict_fp(cam05_core)

find_package(Threads REQUIRED)
target_link_libraries(cam05_core PRIVATE Threads::Threads)
if(CAM05_WITH_OPENCV)
    if(ANDROID AND CAM05_LIBRARY_TYPE STREQUAL "STATIC")
        # Match the static Android SDK modules consumed by the Score06 JNI link.
        set(OpenCV_STATIC ON)
    endif()
    find_package(OpenCV 4.12.0 EXACT CONFIG REQUIRED COMPONENTS core imgproc)
    target_sources(cam05_core PRIVATE src/preprocess.cpp)
    target_compile_definitions(cam05_core PRIVATE CAM05_WITH_OPENCV=1)
    target_include_directories(cam05_core PRIVATE ${OpenCV_INCLUDE_DIRS})
    target_link_libraries(cam05_core PRIVATE ${OpenCV_LIBS})
endif()

if(NOT ANDROID)
    add_executable(cam05_replay tools/replay.cpp)
    target_include_directories(cam05_replay PRIVATE src)
    target_link_libraries(cam05_replay PRIVATE cam05::core)
    cam05_strict_fp(cam05_replay)
    if(CAM05_WITH_OPENCV)
        target_compile_definitions(cam05_replay PRIVATE CAM05_WITH_OPENCV=1)
        target_include_directories(cam05_replay PRIVATE ${OpenCV_INCLUDE_DIRS})
        target_link_libraries(cam05_replay PRIVATE ${OpenCV_LIBS})
    endif()

    include(CTest)
    if(BUILD_TESTING)
        add_executable(cam05_tests tests/tests.cpp)
        target_include_directories(cam05_tests PRIVATE src)
        target_link_libraries(cam05_tests PRIVATE cam05::core Threads::Threads)
        if(CAM05_WITH_OPENCV)
            target_compile_definitions(cam05_tests PRIVATE CAM05_WITH_OPENCV=1)
        endif()
        cam05_strict_fp(cam05_tests)
        add_test(NAME cam05_synthetic COMMAND cam05_tests)
        add_executable(cam05_lifetime_tests tests/lifetime.cpp src/abi.cpp)
        target_compile_definitions(cam05_lifetime_tests PRIVATE CAM05_WITH_OPENCV=1)
        target_include_directories(cam05_lifetime_tests PRIVATE include src)
        target_compile_features(cam05_lifetime_tests PRIVATE cxx_std_17)
        target_link_libraries(cam05_lifetime_tests PRIVATE Threads::Threads)
        cam05_strict_fp(cam05_lifetime_tests)
        add_test(NAME cam05_lifetime COMMAND cam05_lifetime_tests)
    endif()
endif()
