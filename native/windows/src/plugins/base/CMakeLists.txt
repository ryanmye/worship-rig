# What both halves of the plugin host use: a JSON value with "absent", and the rules for a plugin's text. Any system.
if(TARGET win_plugins_base)
  return()
endif()
add_library(win_plugins_base STATIC ${CMAKE_CURRENT_LIST_DIR}/json.cpp ${CMAKE_CURRENT_LIST_DIR}/text.cpp)
target_include_directories(win_plugins_base PUBLIC ${CMAKE_CURRENT_LIST_DIR})
target_link_libraries(win_plugins_base PRIVATE rig_third_party)
rig_target_defaults(win_plugins_base)
