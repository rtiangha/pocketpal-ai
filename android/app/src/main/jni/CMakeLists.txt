# PocketPal application CMake.
#
# Why this file exists at all: dropping `externalNativeBuild.cmake.path`
# in build.gradle disables the React Native plugin's auto-injection of
# its default-app-setup CMakeLists, so we own the `appmodules` library
# from here on. The `include(...)` below is what keeps autolinking,
# TurboModule registration, and prefab linkage to libreactnative.so
# working — i.e. it's what makes the app boot.
#
# Why our extra source lives in a subdirectory: RN's template at
# default-app-setup/ReactNative-application.cmake does
# `file(GLOB *.cpp)` non-recursively in this directory, treating the
# presence of any *.cpp here as "user owns OnLoad.cpp too." Keeping
# extra sources like `hardware_info.cpp` and `opencl_bundle.cpp` under
# src/ leaves that glob empty so the upstream default-app-setup/OnLoad.cpp
# (PlatformConstants + autolinked TurboModules + Fabric registry) keeps
# being picked up. We then add our sources explicitly via `target_sources`
# after the include.
# Net effect: no vendored Meta code, nothing to resync on RN bumps.

cmake_minimum_required(VERSION 3.13)

# Library name expected by RN; do not rename — SoLoader maps it at startup.
project(appmodules)

include(${REACT_ANDROID_DIR}/cmake-utils/ReactNative-application.cmake)

target_sources(${CMAKE_PROJECT_NAME} PRIVATE
    src/hardware_info.cpp
    src/opencl_bundle.cpp
    src/stderr_to_logcat.cpp
)

# --- Bundled Adreno OpenCL driver (src/opencl_bundle.cpp) -----------------------------------
# Loading the bundled driver needs linkernsbypass, which llama.rn's patch adds under
# node_modules/llama.rn/third_party/libadrenotools (so it exists once `yarn install` has applied
# patches/llama.rn+*.patch). linkernsbypass only supports arm64-v8a; Gradle still configures this
# project once per ABI the build targets, so other ABIs get a stub (the exported function returns
# null and OpenCL stays off). On arm64 a missing linkernsbypass is a build error: it means the
# patch was not applied, and a build without the driver would silently lose the GPU path.
set(PP_LNB_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../node_modules/llama.rn/third_party/libadrenotools/lib/linkernsbypass)

if (CMAKE_ANDROID_ARCH_ABI STREQUAL "arm64-v8a")
    if (NOT EXISTS ${PP_LNB_DIR}/CMakeLists.txt)
        message(FATAL_ERROR "linkernsbypass not found at ${PP_LNB_DIR}. Is patches/llama.rn+*.patch applied (yarn install)?")
    endif ()
    add_subdirectory(${PP_LNB_DIR} ${CMAKE_CURRENT_BINARY_DIR}/linkernsbypass)
    target_compile_definitions(${CMAKE_PROJECT_NAME} PRIVATE POCKETPAL_BUNDLE_ENABLED=1)
    target_link_libraries(${CMAKE_PROJECT_NAME} linkernsbypass)
    message(STATUS "PocketPal bundled OpenCL driver support: enabled")
else ()
    message(STATUS "PocketPal bundled OpenCL driver support: disabled for ABI '${CMAKE_ANDROID_ARCH_ABI}'")
endif ()
