# Worship Rig for Windows: one program, the core linked in. Built by ci/app.ps1 with clang-cl; needs the WebView2 SDK
# (NuGet package Microsoft.Web.WebView2, unpacked) in WEBVIEW2_SDK.
cmake_minimum_required(VERSION 3.20)
cmake_policy(SET CMP0091 NEW)
if(NOT DEFINED CMAKE_MSVC_RUNTIME_LIBRARY)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()
project(worship_rig_windows LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
set(WEBVIEW2_SDK "" CACHE PATH "the unpacked Microsoft.Web.WebView2 package")
set(RIG_WIN_PRE "alpha.3" CACHE STRING "what follows native/VERSION; empty for a release")
file(STRINGS "${CMAKE_CURRENT_SOURCE_DIR}/../VERSION" RIG_WIN_BASE LIMIT_COUNT 1)
set(RIG_WIN_VERSION "${RIG_WIN_BASE}")
if(RIG_WIN_PRE)
  string(APPEND RIG_WIN_VERSION "-${RIG_WIN_PRE}")
endif()

enable_testing()
set(RIG_BUILD_TESTS OFF CACHE BOOL "core tests" FORCE)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../core ${CMAKE_BINARY_DIR}/core)
list(APPEND CMAKE_MODULE_PATH ${CMAKE_CURRENT_SOURCE_DIR}/../core/cmake)
include(RigWarnings)

# ---- the shell's window-free part and its tests (any system)
add_library(win_shell_files STATIC src/shell/files.cpp)
target_include_directories(win_shell_files PUBLIC src/shell)
target_link_libraries(win_shell_files PUBLIC rig_third_party)
rig_target_defaults(win_shell_files)
add_executable(win_shell_tests tests/files_test.cpp)
target_include_directories(win_shell_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../core/third_party/doctest)
target_link_libraries(win_shell_tests PRIVATE win_shell_files)
target_compile_definitions(win_shell_tests PRIVATE RIG_REPO="${CMAKE_CURRENT_SOURCE_DIR}/../..")
rig_test_defaults(win_shell_tests)
if(MSVC)
  target_sources(win_shell_tests PRIVATE ../core/cmake/utf8.manifest)
endif()
add_test(NAME unit.win-shell COMMAND win_shell_tests)
add_subdirectory(src/plugins/base)
add_subdirectory(src/plugins/store)
add_subdirectory(src/update)
add_subdirectory(src/plugins/run)
add_subdirectory(src/remote)
add_subdirectory(src/desk)
add_subdirectory(src/files)
if(NOT WIN32)
  return()
endif()

add_subdirectory(src/io)

# ---- the page's scripts, as C++ text
set(gen ${CMAKE_CURRENT_BINARY_DIR}/generated)
function(page_scripts folder out)  # file:name ...
  string(REPLACE ";" "|" pairs "${ARGN}")
  list(TRANSFORM ARGN REPLACE ":.*" "")
  list(TRANSFORM ARGN PREPEND ${CMAKE_CURRENT_SOURCE_DIR}/${folder}/ OUTPUT_VARIABLE files)
  add_custom_command(
    OUTPUT ${gen}/${out}
    COMMAND ${CMAKE_COMMAND} -DPAGE=${CMAKE_CURRENT_SOURCE_DIR}/${folder} -DOUT=${gen}/${out} -DPAIRS=${pairs}
            -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/page_scripts.cmake
    DEPENDS ${files} ${CMAKE_CURRENT_SOURCE_DIR}/cmake/page_scripts.cmake
    VERBATIM)
endfunction()
page_scripts(src/shell/page page_scripts.h bridge.js:kBridgeJs windows.js:kWindowsJs drop.js:kDropJs selftest.js:kSelfTestHookJs stopped.html:kStoppedHtml)
page_scripts(src/plugins/run/page guard_scripts.h guard.js:kGuardJs channel_before.js:kChannelBeforeJs window_input.js:kWindowInputJs)

string(REPLACE "." "," RIG_WIN_NUMBERS "${RIG_WIN_BASE}")
configure_file(res/app.rc.in ${gen}/app.rc @ONLY)

add_executable(worship_rig WIN32
  src/shell/main.cpp src/shell/app.cpp src/shell/ops.cpp src/shell/ops_plugins.cpp src/shell/ops_update.cpp src/shell/webview.cpp src/shell/webview_options.cpp src/shell/crash.cpp src/shell/selftest.cpp
  src/remote/selftest_remote.cpp src/desk/desk_win.cpp src/desk/app_desk.cpp src/desk/selftest_desk.cpp src/files/app_files.cpp src/files/selftest_files.cpp
  src/plugins/run/page.cpp src/plugins/run/runner.cpp src/plugins/run/host.cpp src/plugins/run/sounds.cpp src/plugins/run/window.cpp
  src/plugins/run/selftest_plugins.cpp src/plugins/store/selftest_store.cpp
  ${gen}/guard_scripts.h
  ${gen}/page_scripts.h ${gen}/app.rc)
set_target_properties(worship_rig PROPERTIES OUTPUT_NAME "Worship Rig")
target_include_directories(worship_rig PRIVATE ${gen} res src/shell)
target_include_directories(worship_rig SYSTEM PRIVATE ${WEBVIEW2_SDK}/build/native/include)
target_compile_definitions(worship_rig PRIVATE RIG_WIN_VERSION="${RIG_WIN_VERSION}" UNICODE _UNICODE NOMINMAX
  WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00 NTDDI_VERSION=0x0A000008)
target_link_libraries(worship_rig PRIVATE win_shell_files rig_core rig_hostkit win_io win_remote win_desk win_files win_plugins_run win_update
  user32 gdi32 shell32 ole32 oleaut32 advapi32 shlwapi comctl32 dwmapi uuid version psapi wtsapi32)
rig_target_defaults(worship_rig)
if(MSVC)
  target_sources(worship_rig PRIVATE res/app.manifest)
  target_link_libraries(worship_rig PRIVATE ${WEBVIEW2_SDK}/build/native/x64/WebView2LoaderStatic.lib)
  # Microsoft's headers are not ours to warn about; ICF and REF keep the program small, the .pdb stays with the logs
  target_compile_options(worship_rig PRIVATE /Zi)
  target_link_options(worship_rig PRIVATE /DEBUG /OPT:REF /OPT:ICF /PDBALTPATH:%_PDB%)
endif()
