# The window-free half of the shortcuts, the icon by the clock and the start entry (desk.h). Needs win_plugins_base; the test asks
# rig_hostkit whether the menu's commands are ones.
add_library(win_desk STATIC ${CMAKE_CURRENT_LIST_DIR}/desk.cpp)
target_include_directories(win_desk PUBLIC ${CMAKE_CURRENT_LIST_DIR})
target_link_libraries(win_desk PUBLIC win_plugins_base)
rig_target_defaults(win_desk)

add_executable(win_desk_tests ${CMAKE_CURRENT_LIST_DIR}/../../tests/desk_test.cpp)
target_include_directories(win_desk_tests PRIVATE ${CMAKE_CURRENT_LIST_DIR}/../../../core/third_party/doctest)
target_link_libraries(win_desk_tests PRIVATE win_desk rig_hostkit)
rig_test_defaults(win_desk_tests)
add_test(NAME win.desk COMMAND win_desk_tests)
