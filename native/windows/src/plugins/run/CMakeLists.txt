# Plugins, the half that runs them. This library is plain C++ (the rules, one run's session, the network, the
# person's own sounds: tested on any system);
# the browser part (runner, host, windows) is compiled into the app, ../../../CMakeLists.txt.
add_library(win_plugins_run STATIC policy.cpp cards.cpp session.cpp user_sounds.cpp
  net_rules.cpp net_wire.cpp net_broker.cpp)
target_include_directories(win_plugins_run PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(win_plugins_run PUBLIC win_plugins_store PRIVATE rig_hostkit)
target_include_directories(win_plugins_run PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/src/hostkit)
if(WIN32)
  target_sources(win_plugins_run PRIVATE net_tls_win.cpp)
  target_compile_definitions(win_plugins_run PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
  target_link_libraries(win_plugins_run PRIVATE ws2_32 iphlpapi secur32 crypt32)
endif()
rig_target_defaults(win_plugins_run)
add_executable(win_plugins_run_tests ${CMAKE_CURRENT_SOURCE_DIR}/../../../tests/plugins_run_test.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/../../../tests/plugins_net_test.cpp)
target_include_directories(win_plugins_run_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/third_party/doctest
  ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/src/hostkit)
target_link_libraries(win_plugins_run_tests PRIVATE win_plugins_run rig_hostkit)
if(WIN32)
  target_sources(win_plugins_run_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../tests/plugins_tls_test.cpp)
  target_compile_definitions(win_plugins_run_tests PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
  target_link_libraries(win_plugins_run_tests PRIVATE ws2_32 secur32 crypt32 ncrypt)
endif()
target_compile_definitions(win_plugins_run_tests PRIVATE RIG_REPO="${CMAKE_CURRENT_SOURCE_DIR}/../../../../..")
rig_test_defaults(win_plugins_run_tests)
if(MSVC)
  target_sources(win_plugins_run_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../core/cmake/utf8.manifest)
endif()
add_test(NAME unit.win-plugins-run COMMAND win_plugins_run_tests)
