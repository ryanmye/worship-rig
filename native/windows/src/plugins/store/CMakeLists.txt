# Plugins, the half that keeps them (store.h). Plain C++ but for http_win.cpp and what is behind _WIN32, so its tests run
# on any system.
set(tp ${CMAKE_CURRENT_SOURCE_DIR}/../../../third_party)
add_library(win_plugins_third_party STATIC ${tp}/monocypher/monocypher.c ${tp}/monocypher/monocypher-ed25519.c
  ${tp}/miniz/miniz.c)
target_include_directories(win_plugins_third_party PUBLIC ${tp}/monocypher ${tp}/miniz)
# only unpacking: no zip writer, no file calls
target_compile_definitions(win_plugins_third_party PUBLIC MINIZ_NO_STDIO MINIZ_NO_TIME MINIZ_NO_ARCHIVE_APIS
  MINIZ_NO_DEFLATE_APIS MINIZ_NO_ZLIB_COMPATIBLE_NAMES)
target_compile_options(win_plugins_third_party PRIVATE -w)

add_library(win_plugins_store STATIC manifest.cpp grants.cpp signing.cpp sha256.cpp disk.cpp files.cpp zip.cpp catalog.cpp
  queue.cpp installs.cpp autoupdate.cpp pack.cpp
  net_win.cpp plugins.cpp catalog_host.cpp packs.cpp)
target_include_directories(win_plugins_store PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(win_plugins_store PUBLIC win_plugins_base PRIVATE rig_hostkit win_plugins_third_party)
if(WIN32)
  target_link_libraries(win_plugins_store PRIVATE crypt32 winhttp)
endif()
rig_target_defaults(win_plugins_store)

# ---- tests (any system)
set(tests ${CMAKE_CURRENT_SOURCE_DIR}/../../../tests/store)
add_executable(store_tool ${tests}/classify_main.cpp)
target_link_libraries(store_tool PRIVATE win_plugins_store)
rig_test_defaults(store_tool)
if(MSVC)
  target_sources(store_tool PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/cmake/utf8.manifest)
endif()
add_executable(store_tests ${tests}/main.cpp ${tests}/store_test.cpp ${tests}/flow_test.cpp)
target_include_directories(store_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/third_party/doctest)
target_link_libraries(store_tests PRIVATE win_plugins_store win_plugins_third_party)
target_compile_definitions(store_tests PRIVATE RIG_REPO="${CMAKE_CURRENT_SOURCE_DIR}/../../../../..")
rig_test_defaults(store_tests)
if(MSVC)
  target_sources(store_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/cmake/utf8.manifest)
endif()
add_test(NAME unit.win-store COMMAND store_tests)
find_program(NODE_EXECUTABLE node)
if(NODE_EXECUTABLE)
  add_test(NAME unit.win-store-vectors COMMAND ${NODE_EXECUTABLE} --test
           ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../test/unit/plugins/windows-store.test.mjs)
  set_tests_properties(unit.win-store-vectors PROPERTIES ENVIRONMENT "RIG_STORE_TOOL=$<TARGET_FILE:store_tool>")
endif()
