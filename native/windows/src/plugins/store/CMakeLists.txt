# Plugins, the half that keeps them (store.h). Plain C++ but for http_win.cpp and what is behind _WIN32, so its tests run
# on any system.
add_library(win_plugins_store STATIC store_stub.cpp)
target_include_directories(win_plugins_store PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(win_plugins_store PUBLIC win_plugins_base PRIVATE rig_hostkit)
rig_target_defaults(win_plugins_store)
