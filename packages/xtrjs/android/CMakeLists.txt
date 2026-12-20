# libxtr.so: the shared JSI installer (../cpp/xtr_jsi.cpp), the «Xtr» C++ TurboModule (../cpp/XtrModule.cpp), the files of
# persisted stores (../cpp/xtr_files*.cpp) and its registration (src/main/cpp/OnLoad.cpp), linked with the app's code:
#   - xtr-mode.txt = native: <XTR_LIB_ROOT>/<variant>/<abi>/libxtr_app.a, the Rust staticlib left by
#     the xtrBuild<Variant> task in build.gradle (cargo-ndk) before this build;
#   - otherwise (Debug, XTR_BUILD=never or no .xtr.ts files): the stub (xtr_registry() returns NULL), no Rust.
# xtr-mode.txt is in CMAKE_CONFIGURE_DEPENDS: if the task changes it, ninja reconfigures before
# compiling. A change in libxtr_app.a triggers a relink (it is a link dependency).
cmake_minimum_required(VERSION 3.13)
project(xtr C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(XTR_CPP "${CMAKE_CURRENT_SOURCE_DIR}/../cpp")
if(NOT XTR_VARIANT)
  set(XTR_VARIANT "debug")
endif()
set(XTR_VARIANT_DIR "${XTR_LIB_ROOT}/${XTR_VARIANT}")
set(XTR_MODE_FILE "${XTR_VARIANT_DIR}/xtr-mode.txt")

# Without the Gradle task (e.g. an Android Studio sync) there is no xtr-mode.txt yet: it is created with
# «stub» so it can be depended on; the task rewrites it before every build.
if(XTR_LIB_ROOT AND NOT EXISTS "${XTR_MODE_FILE}")
  file(WRITE "${XTR_MODE_FILE}" "stub\n")
endif()
set(XTR_MODE "stub")
if(EXISTS "${XTR_MODE_FILE}")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${XTR_MODE_FILE}")
  file(STRINGS "${XTR_MODE_FILE}" XTR_MODE LIMIT_COUNT 1)
endif()

find_package(ReactAndroid REQUIRED CONFIG)
# React Native's headers include folly: its flags (FOLLY_NO_CONFIG…) are React Native's.
if(REACT_NATIVE_DIR AND EXISTS "${REACT_NATIVE_DIR}/ReactAndroid/cmake-utils/folly-flags.cmake")
  include("${REACT_NATIVE_DIR}/ReactAndroid/cmake-utils/folly-flags.cmake")
else()
  set(folly_FLAGS -DFOLLY_NO_CONFIG=1 -DFOLLY_HAVE_CLOCK_GETTIME=1 -DFOLLY_USE_LIBCPP=1 -DFOLLY_CFG_NO_COROUTINES=1 -DFOLLY_MOBILE=1 -DFOLLY_HAVE_RECVMMSG=1 -DFOLLY_HAVE_PTHREAD=1 -DFOLLY_HAVE_XSI_STRERROR_R=1)
endif()

add_library(xtr SHARED
  "${XTR_CPP}/xtr_jsi.cpp"
  "${XTR_CPP}/XtrModule.cpp"
  "${XTR_CPP}/xtr_files.cpp"
  "${XTR_CPP}/xtr_files_jsi.cpp"
  src/main/cpp/OnLoad.cpp
  src/main/cpp/XtrUnicode.cpp
)
target_include_directories(xtr PRIVATE "${XTR_CPP}")
target_compile_options(xtr PRIVATE -Wall -fexceptions -frtti ${folly_FLAGS})

set(XTR_APP_LIB "${XTR_VARIANT_DIR}/${ANDROID_ABI}/libxtr_app.a")
if(XTR_MODE STREQUAL "native" AND EXISTS "${XTR_APP_LIB}")
  message(STATUS "XTR: ${XTR_VARIANT} ${ANDROID_ABI}: native code (${XTR_APP_LIB})")
  add_library(xtr_app STATIC IMPORTED)
  set_target_properties(xtr_app PROPERTIES IMPORTED_LOCATION "${XTR_APP_LIB}")
# The Rust staticlib needs libc, libm, libdl and Android's log. libm goes BEFORE the .a: the
# staticlib bundles compiler_builtins, which on Android defines a weak `cbrt` (its libm port); if the linker
# has not seen libm.so yet, it takes cbrt from the .a and Math.cbrt yields different bits than Hermes, which uses bionic's.
  target_link_libraries(xtr PRIVATE m xtr_app dl)
else()
  if(XTR_MODE STREQUAL "native")
    message(WARNING "XTR: ${XTR_APP_LIB} not found: ${ANDROID_ABI} uses JavaScript")
  else()
    message(STATUS "XTR: ${XTR_VARIANT} ${ANDROID_ABI}: no native code (stub)")
  endif()
  target_sources(xtr PRIVATE "${XTR_CPP}/stub/xtr_stub.c")
endif()

target_link_libraries(xtr PRIVATE ReactAndroid::jsi ReactAndroid::reactnative android log)
# 16 KB pages (Android 15+): NDK 28 already does it by default; with 27 it has to be requested.
target_link_options(xtr PRIVATE "-Wl,-z,max-page-size=16384")
# Only JNI_OnLoad and the Java_* native methods are exported (src/main/cpp/libxtr.map): with every other symbol local,
# the release build's --gc-sections drops the code nobody reaches (measured for a one-function app: 1.80 MB to 0.72 MB
# stripped on arm64-v8a). The unstripped library keeps every name for crash reporters.
target_link_options(xtr PRIVATE "-Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/libxtr.map")
set_property(TARGET xtr APPEND PROPERTY LINK_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/libxtr.map")
