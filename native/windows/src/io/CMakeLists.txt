# win_io: audio, MIDI and m4a decoding for the Windows app (win_io.h). Added by native/windows/CMakeLists.txt after the
# core; on its own it brings the core in itself:
#   cmake -S native/windows/src/io -B build -G Ninja && cmake --build build --target win_io_tests && ctest --test-dir build
cmake_minimum_required(VERSION 3.20)
if(NOT TARGET rig_core)
  project(win_io LANGUAGES C CXX)
  set(CMAKE_CXX_STANDARD 20)
  set(CMAKE_CXX_STANDARD_REQUIRED ON)
  set(CMAKE_CXX_EXTENSIONS OFF)
  if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release)
  endif()
  set(RIG_BUILD_TESTS OFF CACHE BOOL "core tests" FORCE)
  enable_testing()
  add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../../../core ${CMAKE_BINARY_DIR}/core)
endif()

add_library(win_io STATIC win_io.cpp)
target_include_directories(win_io PUBLIC ${CMAKE_CURRENT_SOURCE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/..)
target_link_libraries(win_io PUBLIC rig_core)
