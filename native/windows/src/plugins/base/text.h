// Text a plugin wrote, as Worship Rig checks, shows and logs it (RigPluginPolicy.swift, RigPluginText): no control,
// bidi or invisible characters, no stacks of marks, never a secret. "Characters" are code points, but for `display`'s
// cut, which counts a base with its marks as one, as the Mac's does. display, isPlain and redact are store.h's.
#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace rigplug::text {

std::u32string decode(std::string_view utf8);  // bytes that aren't UTF-8 → U+FFFD
std::string encode(std::u32string_view s);
size_t length(std::string_view utf8);          // code points

bool isBidiOrInvisible(char32_t c);
bool isControl(char32_t c);
/** \p{M}: a combining mark. */
bool isMark(char32_t c);

/** Safe to show: controls become one space, bidi and invisible characters and a fifth mark in a row go; at most `max`. */
std::string display(std::string_view s, int max);
/** `plainText`: none of those at all, and min..max characters. */
bool isPlain(std::string_view s, int min, int max);
/** `s` with every secret of 4 characters or more masked, also one split by characters that don't show. */
std::string redact(std::string s, const std::vector<std::string> &secrets);
std::u32string skeleton(std::string_view s);

/** 1..max of a-z 0-9 and `more`. */
bool isWord(std::string_view s, size_t max, std::string_view more);

}  // namespace rigplug::text
