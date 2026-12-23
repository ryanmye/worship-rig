# The app's own updater (update.h). Any system; it uses the plugin store's disk, network and version rules.
add_library(win_update STATIC update.cpp)
target_include_directories(win_update PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(win_update PUBLIC win_plugins_store)
rig_target_defaults(win_update)
target_sources(store_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../tests/store/update_test.cpp)
target_link_libraries(store_tests PRIVATE win_update)
