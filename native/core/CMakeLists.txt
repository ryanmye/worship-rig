cmake_minimum_required(VERSION 3.20)
# native/VERSION is the one 2.x version (lane small2): rig_version_string() reports it, and the Apple apps' project.yml
# MARKETING_VERSION must equal it (XcodeGen reads no files, so it is a checked copy; release-native.yml and
# package-release.sh check the tag and the bundle against it). package.json's version is the Electron 1.x line's.
file(STRINGS "${CMAKE_CURRENT_SOURCE_DIR}/../VERSION" RIG_VERSION LIMIT_COUNT 1)
string(STRIP "${RIG_VERSION}" RIG_VERSION)
if(NOT RIG_VERSION MATCHES "^[0-9]+\\.[0-9]+\\.[0-9]+$")
  message(FATAL_ERROR "native/VERSION must hold X.Y.Z, found '${RIG_VERSION}'")
endif()
set(_rig_project_yml "${CMAKE_CURRENT_SOURCE_DIR}/../apple/project.yml")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/../VERSION")
if(EXISTS "${_rig_project_yml}")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${_rig_project_yml}")
  file(STRINGS "${_rig_project_yml}" _rig_mv REGEX "^ *MARKETING_VERSION:" LIMIT_COUNT 1)
  string(REGEX REPLACE "^ *MARKETING_VERSION: *\"?([0-9][0-9.]*)\"?.*$" "\\1" _rig_mv "${_rig_mv}")
  if(NOT _rig_mv STREQUAL RIG_VERSION)
    message(FATAL_ERROR "native/VERSION says ${RIG_VERSION} but native/apple/project.yml MARKETING_VERSION says "
                        "'${_rig_mv}': set both to the release version (MAC_CHECK step 7)")
  endif()
endif()
cmake_policy(SET CMP0091 NEW)  # CMAKE_MSVC_RUNTIME_LIBRARY
if(NOT DEFINED CMAKE_MSVC_RUNTIME_LIBRARY)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")  # Windows: the static CRT, nothing to install
endif()
project(rig_core VERSION ${RIG_VERSION} LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_C_STANDARD 11)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

option(RIG_BUILD_TESTS "Build unit tests and tools" ON)
set(RIG_SANITIZE "" CACHE STRING "address;undefined | thread (semicolon separated)")

list(APPEND CMAKE_MODULE_PATH ${CMAKE_CURRENT_SOURCE_DIR}/cmake)
include(RigWarnings)

get_filename_component(RIG_REPO_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
# The sha in rig_version_string(): $ENV{RIG_GIT_DESCRIBE} when set (tools/mac/check.sh: the revision it exported),
# else HEAD of the checkout whose top level is RIG_REPO_ROOT, else "nogit". Lane CHECKSH: a tree exported or copied
# into a folder of some other checkout (check.sh --cache inside a worktree) took that checkout's HEAD (METER review:
# the self-test stamped "2.0.0-f5fcbce" for --rev 4c5acfc); test/unit/mac-check/check-sh.test.mjs
set(RIG_GIT_DESCRIBE "nogit")
find_package(Git QUIET)
if(NOT "$ENV{RIG_GIT_DESCRIBE}" STREQUAL "")
  if(NOT "$ENV{RIG_GIT_DESCRIBE}" MATCHES "^[0-9A-Za-z._-]+$")
    message(FATAL_ERROR "RIG_GIT_DESCRIBE='$ENV{RIG_GIT_DESCRIBE}': letters, digits, '.', '_' or '-' only")
  endif()
  set(RIG_GIT_DESCRIBE "$ENV{RIG_GIT_DESCRIBE}")
elseif(GIT_FOUND)
  execute_process(COMMAND ${GIT_EXECUTABLE} -C ${RIG_REPO_ROOT} rev-parse --show-toplevel
                  OUTPUT_VARIABLE _top OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
  if(_top)
    file(REAL_PATH "${_top}" _top)
    file(REAL_PATH "${RIG_REPO_ROOT}" _root)
    if(_top STREQUAL _root)
      execute_process(COMMAND ${GIT_EXECUTABLE} -C ${RIG_REPO_ROOT} rev-parse --short HEAD
                      OUTPUT_VARIABLE _sha OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
      if(_sha)
        set(RIG_GIT_DESCRIBE "${_sha}")
      endif()
    endif()
  endif()
endif()

if(WIN32)
  add_compile_definitions(NOMINMAX WIN32_LEAN_AND_MEAN _USE_MATH_DEFINES _CRT_SECURE_NO_WARNINGS
                          _CRT_NONSTDC_NO_WARNINGS)
endif()

set(_san_flags "")
if(RIG_SANITIZE)
  string(REPLACE ";" "," _san "${RIG_SANITIZE}")
  set(_san_flags -fsanitize=${_san} -fno-omit-frame-pointer -fno-sanitize-recover=all)
  add_compile_options(${_san_flags})
  add_link_options(${_san_flags})
endif()

# ---- third party (vendored, see third_party/README.md): compiled without warnings -------------------------------
add_library(rig_third_party STATIC
  third_party/yyjson/yyjson.c
  third_party/pffft/src/pffft.c
  third_party/pffft/src/pffft_common.c
  third_party/impl/dr_libs_impl.c
  third_party/qrcodegen/qrcodegen.cpp)  # remote lane (D45): the Settings › Remote QR code (rig_hostkit)
target_include_directories(rig_third_party PUBLIC
  third_party/yyjson third_party/dr_libs third_party/pffft/include/pffft third_party/qrcodegen)
target_include_directories(rig_third_party PRIVATE third_party/pffft/src)
# -ffp-contract=off here too: pffft/dr_mp3 feed parity paths, and clang on arm64 contracts a*b+c into FMA by default
# (SETUP_REVIEW A9)
if(RIG_CLANG_CL)
  target_compile_options(rig_third_party PRIVATE -w /clang:-ffp-contract=off)
elseif(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(rig_third_party PRIVATE -w -ffp-contract=off)
else()
  target_compile_options(rig_third_party PRIVATE -w)
endif()
if(WIN32)
  target_compile_definitions(rig_third_party PUBLIC PFFFT_STATIC_DEFINE)  # else its header says dllimport
endif()
if(UNIX)
  target_link_libraries(rig_third_party PUBLIC m)
endif()

# ---- module lists ------------------------------------------------------------------------------------------------
# Adding a module = adding files (BUILD_PLAN "Rules"): every src/**/*.cpp is compiled into rig_core, every
# src/**/*_register.cpp is a self-registration point (api/registry.h), every src/**/*.cmake is a build hook (below),
# every tests/**/*.cpp is a test source, every
# TEST_SUITE("x") becomes ctest `unit.x` (suite "realtime" -> `rt.realtime`), every tests/golden_ids/<name>.ids becomes
# ctest `golden.<name>`. No task edits this file to add a module.
include(RigModules)
set(RIG_GEN_DIR ${CMAKE_CURRENT_BINARY_DIR}/generated)
set(RIG_SOURCE_EXCLUDE "" CACHE STRING
    "regex of src/ paths left out of rig_core (orchestrator: isolate a task's unfinished files; empty in CI)")
file(GLOB_RECURSE RIG_CORE_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp)
list(FILTER RIG_CORE_SOURCES EXCLUDE REGEX "/third_party/")  # vendored code: added by its module's .cmake hook
list(FILTER RIG_CORE_SOURCES EXCLUDE REGEX "/src/hostkit/")   # its own library (below): not part of the engine
if(RIG_SOURCE_EXCLUDE)
  list(FILTER RIG_CORE_SOURCES EXCLUDE REGEX "${RIG_SOURCE_EXCLUDE}")
endif()
list(SORT RIG_CORE_SOURCES)
rig_module_list(${CMAKE_CURRENT_SOURCE_DIR}/src "" ${RIG_GEN_DIR}/rig_modules.inc)

# ---- the core ----------------------------------------------------------------------------------------------------
add_library(rig_core STATIC ${RIG_CORE_SOURCES})
target_include_directories(rig_core PUBLIC include PRIVATE src ${RIG_GEN_DIR})
target_include_directories(rig_core PUBLIC $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/src>)
target_compile_definitions(rig_core PRIVATE RIG_GIT_DESCRIBE="${RIG_GIT_DESCRIBE}" RIG_VERSION="${RIG_VERSION}")
target_link_libraries(rig_core PUBLIC rig_third_party)
find_package(Threads REQUIRED)
target_link_libraries(rig_core PUBLIC Threads::Threads)
if(WIN32)
  target_link_libraries(rig_core PUBLIC winmm)  # timeBeginPeriod (api/engine.cpp)
endif()
rig_target_defaults(rig_core)
set_target_properties(rig_core PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON)
# Per-module build hooks: every src/**/*.cmake is included here, after rig_core exists, so a module can add include
# directories (e.g. -isystem for vendored headers), definitions or vendored sources without editing this file.
# Hooks touch only rig_core settings for their own files (target_sources, set_source_files_properties,
# target_include_directories(rig_core SYSTEM PRIVATE ...)).
file(GLOB_RECURSE RIG_MODULE_HOOKS CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/*.cmake)
list(SORT RIG_MODULE_HOOKS)
foreach(hook ${RIG_MODULE_HOOKS})
  include(${hook})
endforeach()

# ---- rig_hostkit (lane N1): host-side helpers for the Apple shell and rig-devhost (include/rig/rig_hostkit.h): the
# patch-pack scanner. Its own static library, independent of rig_core; yyjson from rig_third_party.
file(GLOB RIG_HOSTKIT_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/hostkit/*.cpp)
if(WIN32)
  # Not in the Windows app: the phone remote's server (POSIX sockets; its models stay in, tested) and Delete sounds
  # (its rules are the Mac's Trash and APFS). rig_remote_* and rig_hostkit_{deletable,trash}_samples aren't there.
  set(RIG_HOSTKIT_POSIX "/(remote_server|remote_static|remote_net|remote_c|sample_delete)\\.cpp$")
  list(FILTER RIG_HOSTKIT_SOURCES EXCLUDE REGEX "${RIG_HOSTKIT_POSIX}")
endif()
list(SORT RIG_HOSTKIT_SOURCES)
add_library(rig_hostkit STATIC ${RIG_HOSTKIT_SOURCES})
target_include_directories(rig_hostkit PUBLIC include PRIVATE src/hostkit)
target_link_libraries(rig_hostkit PRIVATE rig_third_party Threads::Threads)  # Threads: the remote server (D45)
rig_target_defaults(rig_hostkit)
set_target_properties(rig_hostkit PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON)

if(RIG_BUILD_TESTS)
  enable_testing()
  find_program(NODE_EXECUTABLE node)

  file(GLOB_RECURSE RIG_FIXTURE_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/tools/common/*.cpp)
  add_library(rig_fixture STATIC ${RIG_FIXTURE_SOURCES})
  target_link_libraries(rig_fixture PUBLIC rig_core)
  rig_target_defaults(rig_fixture)

  add_executable(rig_render tools/rig_render/main.cpp)
  target_link_libraries(rig_render PRIVATE rig_fixture)
  rig_target_defaults(rig_render)
  rig_utf8_program(rig_render)
  # the name the architecture / build plan use
  add_executable(rig-golden tools/rig_render/main.cpp)
  target_link_libraries(rig-golden PRIVATE rig_fixture)
  rig_target_defaults(rig-golden)
  rig_utf8_program(rig-golden)

  # LEAN (D94): plays a list of bridge messages offline and says what it cost (CPU, memory)
  add_executable(rig_replay tools/rig_replay/main.cpp)
  target_link_libraries(rig_replay PRIVATE rig_core)
  if(APPLE)
    target_link_libraries(rig_replay PRIVATE "-framework AudioToolbox" "-framework CoreFoundation")
  endif()
  rig_target_defaults(rig_replay)
  rig_utf8_program(rig_replay)

  add_executable(rig_bench tools/rig_bench/main.cpp)
  target_link_libraries(rig_bench PRIVATE rig_core)
  rig_target_defaults(rig_bench)
  rig_utf8_program(rig_bench)

  file(GLOB_RECURSE RIG_TEST_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/tests/*.cpp)
  list(FILTER RIG_TEST_SOURCES EXCLUDE REGEX "/tests/hostkit/")  # rig_hostkit_tests (below)
  list(SORT RIG_TEST_SOURCES)
  rig_module_list(${CMAKE_CURRENT_SOURCE_DIR}/tests "tests_" ${RIG_GEN_DIR}/rig_test_modules.inc)
  add_executable(rig_tests ${RIG_TEST_SOURCES})
  target_include_directories(rig_tests PRIVATE third_party/doctest tools/common tests ${RIG_GEN_DIR})
  target_compile_definitions(rig_tests PRIVATE
    RIG_SOURCE_DIR="${CMAKE_CURRENT_SOURCE_DIR}" RIG_REPO_DIR="${RIG_REPO_ROOT}")
  target_link_libraries(rig_tests PRIVATE rig_fixture)
  rig_test_defaults(rig_tests)
  rig_utf8_program(rig_tests)
  if(WIN32)
    target_include_directories(rig_tests PRIVATE tests/win)  # the few POSIX calls the tests make (unistd.h)
  endif()

  rig_test_suites("${RIG_TEST_SOURCES}" _suites)
  foreach(suite ${_suites})
    if(suite STREQUAL "realtime")
      add_test(NAME rt.realtime COMMAND rig_tests -ts=realtime)
      # Lane F1 (CORE1 open 3): xrun and render-time bounds; alone under `ctest -j`, not next to the heavy suites
      set_tests_properties(rt.realtime PROPERTIES LABELS rt RUN_SERIAL TRUE)
    else()
      add_test(NAME unit.${suite} COMMAND rig_tests -ts=${suite})
      set_tests_properties(unit.${suite} PROPERTIES LABELS unit)
      if(suite STREQUAL "core3" OR suite MATCHES "^runtime")
        # CORE3 / Lane F1: tick-gap bounds on the realtime control loop (core3, runtime_preload), `active` counts
        # (runtime); not next to the CPU benchmark suites. CI runs ctest serially anyway: there the tests' own
        # idle-relative bounds carry the load (test_core3.cpp, test_runtime_preload.cpp gapBound)
        set_tests_properties(unit.${suite} PROPERTIES RUN_SERIAL TRUE)
      endif()
    endif()
  endforeach()
  if(NODE_EXECUTABLE)
    add_test(NAME unit.params-drift
             COMMAND ${NODE_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tools/gen-params.mjs --check)
    set_tests_properties(unit.params-drift PROPERTIES LABELS unit)
    # golden fixtures expected to pass: one ctest per tests/golden_ids/<name>.ids (one id per line, # comments)
    file(GLOB RIG_GOLDEN_LISTS CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/tests/golden_ids/*.ids)
    list(SORT RIG_GOLDEN_LISTS)
    foreach(list_file ${RIG_GOLDEN_LISTS})
      get_filename_component(_name ${list_file} NAME_WE)
      file(STRINGS ${list_file} _ids REGEX "^[a-z0-9][a-z0-9.-]*$")
      if(NOT _ids)
        continue()
      endif()
      string(REPLACE ";" "," _ids "${_ids}")
      add_test(NAME golden.${_name}
               COMMAND ${CMAKE_COMMAND} -DRENDER=$<TARGET_FILE:rig_render> -DREPO=${RIG_REPO_ROOT}
                       -DNODE=${NODE_EXECUTABLE} -DOUT=${CMAKE_BINARY_DIR}/golden-out/${_name} -DIDS=${_ids}
                       -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/run_golden.cmake)
      set_tests_properties(golden.${_name} PROPERTIES LABELS golden SKIP_REGULAR_EXPRESSION "GOLDEN-MISSING")
    endforeach()
  endif()

  # ---- rig_hostkit: unit tests (unit.hostkit-*), the CLI the node parity test drives, and that test
  file(GLOB RIG_HOSTKIT_TEST_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/tests/hostkit/*.cpp)
  list(SORT RIG_HOSTKIT_TEST_SOURCES)
  set(_hk_posix_tests "")
  if(WIN32)  # the sources left out above
    set(_hk_posix_tests ${RIG_HOSTKIT_TEST_SOURCES})
    set(_re "/test_(remote_server|remote_static|remote_net|remote_v2_server|sample_delete)\\.cpp$")
    list(FILTER _hk_posix_tests INCLUDE REGEX "${_re}")
    list(FILTER RIG_HOSTKIT_TEST_SOURCES EXCLUDE REGEX "${_re}")
  endif()
  add_executable(rig_hostkit_tests ${RIG_HOSTKIT_TEST_SOURCES})
  target_include_directories(rig_hostkit_tests PRIVATE third_party/doctest src/hostkit)
  # rig_core too (lane N2): the hostkit-core round trip feeds the core the manifest hostkit writes
  target_link_libraries(rig_hostkit_tests PRIVATE rig_hostkit rig_core)
  target_compile_definitions(rig_hostkit_tests PRIVATE RIG_REPO_DIR="${RIG_REPO_ROOT}")
  rig_test_defaults(rig_hostkit_tests)
  rig_utf8_program(rig_hostkit_tests)
  if(WIN32)
    target_include_directories(rig_hostkit_tests PRIVATE tests/win)
  endif()
  rig_test_suites("${RIG_HOSTKIT_TEST_SOURCES}" _hk_suites)
  foreach(suite ${_hk_suites})
    add_test(NAME unit.${suite} COMMAND rig_hostkit_tests -ts=${suite})
    set_tests_properties(unit.${suite} PROPERTIES LABELS unit)
  endforeach()
  rig_test_suites("${_hk_posix_tests}" _hk_skipped)
  foreach(suite ${_hk_skipped})
    if(suite MATCHES "sample-delete")
      rig_skipped_test(unit.${suite} "Delete sounds is not in the Windows app (the Mac's Trash)")
    else()
      rig_skipped_test(unit.${suite} "the phone remote's server is not in the Windows app (POSIX sockets)")
    endif()
  endforeach()
  # lane D52-ui3: the control-plane reserve test drives 12 readers and 4 squatter threads against its own timing
  # checks (pairing < 2 s, a reconnect with PANIC < 2.5 s): never alongside another suite (RUN_SERIAL, not a
  # RESOURCE_LOCK: what it must not share is the CPU, not a named resource)
  if(TEST unit.hostkit-remote-round7)
    set_tests_properties(unit.hostkit-remote-round7 PROPERTIES RUN_SERIAL TRUE)
  endif()
  add_executable(rig-hostkit tools/hostkit/main.cpp)
  target_include_directories(rig-hostkit PRIVATE src/hostkit)
  target_link_libraries(rig-hostkit PRIVATE rig_hostkit)
  rig_target_defaults(rig-hostkit)
  rig_utf8_program(rig-hostkit)
  if(NOT WIN32)
  # remote lane (D45): the browser remote's server on stdin/stdout, for test/phase2/remote (Playwright)
  add_executable(rig-remote-dev tools/hostkit/remote_dev.cpp)
  target_include_directories(rig-remote-dev PRIVATE src/hostkit)
  target_link_libraries(rig-remote-dev PRIVATE rig_hostkit)
  rig_target_defaults(rig-remote-dev)
  endif()
  if(NODE_EXECUTABLE)
    # server.js's scanner and this one on the same generated trees, byte for byte (test/unit/hostkit)
    add_test(NAME unit.hostkit-parity
             COMMAND ${NODE_EXECUTABLE} --test ${RIG_REPO_ROOT}/test/unit/hostkit/parity.test.mjs)
    set_tests_properties(unit.hostkit-parity PROPERTIES LABELS unit TIMEOUT 300
                         ENVIRONMENT "RIG_HOSTKIT_CLI=$<TARGET_FILE:rig-hostkit>")
    # remote lane (D45): rig_bus.h against app/js/shared/bus.js on one generated corpus
    add_test(NAME unit.hostkit-bus-parity
             COMMAND ${NODE_EXECUTABLE} --test ${RIG_REPO_ROOT}/test/unit/hostkit/bus-parity.test.mjs)
    set_tests_properties(unit.hostkit-bus-parity PROPERTIES LABELS unit TIMEOUT 300
                         ENVIRONMENT "RIG_HOSTKIT_CLI=$<TARGET_FILE:rig-hostkit>")
    if(WIN32)
    rig_skipped_test(unit.hostkit-remote-v2-e2e "the phone remote's server is not in the Windows app (POSIX sockets)")
    foreach(_t samples pads)
      rig_skipped_test(unit.hostkit-${_t}-parity
        "compares with server.js on trees Windows can't hold (names with : and ?), in '\\\\' paths; unit.hostkit-${_t} runs")
    endforeach()
    else()
    # full remote (D49): bus v2 end to end, rig-remote-dev --v2 between a WebSocket device and app/js/remote-host.js
    add_test(NAME unit.hostkit-remote-v2-e2e
             COMMAND ${NODE_EXECUTABLE} --test ${RIG_REPO_ROOT}/test/unit/remote/busv2-e2e.test.mjs)
    set_tests_properties(unit.hostkit-remote-v2-e2e PROPERTIES LABELS unit TIMEOUT 300
                         ENVIRONMENT "RIG_REMOTE_DEV=$<TARGET_FILE:rig-remote-dev>")
    # lane N2: the My Samples scanner, server.js's scanUserSamples vs hostkit (URL vs path normalised)
    add_test(NAME unit.hostkit-samples-parity
             COMMAND ${NODE_EXECUTABLE} --test ${RIG_REPO_ROOT}/test/unit/hostkit/samples-parity.test.mjs)
    set_tests_properties(unit.hostkit-samples-parity PROPERTIES LABELS unit TIMEOUT 300
                         ENVIRONMENT "RIG_HOSTKIT_CLI=$<TARGET_FILE:rig-hostkit>")
    # lane N4: the pad-folder listing, server.js's listPads / walkPads vs hostkit (no `url`)
    add_test(NAME unit.hostkit-pads-parity
             COMMAND ${NODE_EXECUTABLE} --test ${RIG_REPO_ROOT}/test/unit/hostkit/pads-parity.test.mjs)
    set_tests_properties(unit.hostkit-pads-parity PROPERTIES LABELS unit TIMEOUT 300
                         ENVIRONMENT "RIG_HOSTKIT_CLI=$<TARGET_FILE:rig-hostkit>")
    endif()
  endif()
endif()
