# Warning and numerics flags for first-party targets. Third-party code is built with -w (see third_party target).
# Windows is clang-cl (the MSVC front end of clang): its /W4 is -Wall -Wextra (a plain -Wall there is -Weverything), and
# clang's own options go through /clang:.
if(CMAKE_CXX_COMPILER_ID STREQUAL "Clang" AND CMAKE_CXX_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC")
  set(RIG_CLANG_CL ON)
else()
  set(RIG_CLANG_CL OFF)
endif()

function(rig_target_defaults tgt)
  if(RIG_CLANG_CL)
    target_compile_options(${tgt} PRIVATE
      /W4 -Wshadow -Wconversion -Wno-sign-conversion /WX
      /clang:-ffp-contract=off /clang:-fno-finite-math-only /clang:-fno-math-errno)
  elseif(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(${tgt} PRIVATE
      -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wno-sign-conversion -Werror
      -ffp-contract=off -fno-finite-math-only -fno-math-errno)
  elseif(MSVC)
    target_compile_options(${tgt} PRIVATE /W4 /WX /fp:precise)
  endif()
endfunction()

# Tests: same warnings minus the numeric-conversion family (test code mixes int/double freely).
function(rig_test_defaults tgt)
  if(RIG_CLANG_CL)
    target_compile_options(${tgt} PRIVATE /W4 /WX /bigobj /clang:-ffp-contract=off /clang:-fno-finite-math-only)
  elseif(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(${tgt} PRIVATE -Wall -Wextra -Wpedantic -Werror -ffp-contract=off -fno-finite-math-only)
  endif()
endfunction()

# Windows: the test programs and tools take UTF-8 arguments and open UTF-8 paths through the CRT (the core and hostkit
# need no manifest: io/files.h, hostkit/fs_node_win.cpp), and folders in tests go past 260 characters.
function(rig_utf8_program tgt)
  if(MSVC)
    target_sources(${tgt} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/cmake/utf8.manifest)
  endif()
endfunction()
