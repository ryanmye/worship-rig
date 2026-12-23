// A JSON value for the plugin host: what a plugin, the page or a file says, checked field by field. "Absent" and null are
// two things, as in the rules (a missing `value` is not `value: null`). Numbers are doubles, as in JavaScript.
#pragma once
#include <cstdint>
#include <initializer_list>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace rigplug {

class J {
 public:
  using Field = std::pair<std::string, J>;
  enum class T : uint8_t { none, null, boolean, number, string, array, object };

  J() = default;  // absent
  J(std::nullptr_t) : t_(T::null) {}
  J(bool b) : t_(T::boolean), b_(b) {}
  J(double n) : t_(T::number), n_(n) {}
  J(int n) : J(static_cast<double>(n)) {}
  J(unsigned n) : J(static_cast<double>(n)) {}
  J(long n) : J(static_cast<double>(n)) {}
  J(unsigned long n) : J(static_cast<double>(n)) {}
  J(long long n) : J(static_cast<double>(n)) {}
  J(unsigned long long n) : J(static_cast<double>(n)) {}
  J(const char *s) : t_(T::string), s_(s) {}
  J(std::string s) : t_(T::string), s_(std::move(s)) {}
  J(std::string_view s) : t_(T::string), s_(s) {}
  template <class P>
  J(const P *) = delete;  // a pointer is not a bool
  static J arr(std::vector<J> v = {});
  static J obj(std::initializer_list<Field> f = {});
  static J strings(const std::vector<std::string> &v);

  /** One JSON value; nullopt: not JSON, a lone surrogate, or nested deeper than 512. A key twice: the last one. */
  static std::optional<J> parse(std::string_view text);
  std::string dump() const { return write(false); }
  /** With sorted keys: equal values, equal text. */
  std::string sorted() const { return write(true); }

  T type() const { return t_; }
  bool none() const { return t_ == T::none; }
  bool null() const { return t_ == T::null; }
  bool isBool() const { return t_ == T::boolean; }
  bool isNum() const { return t_ == T::number; }
  bool isInt() const;  // a whole number (60.0 counts)
  bool isStr() const { return t_ == T::string; }
  bool isArr() const { return t_ == T::array; }
  bool isObj() const { return t_ == T::object; }

  /** true only for a JSON true. */
  bool yes() const { return t_ == T::boolean && b_; }
  double num(double otherwise = 0) const { return t_ == T::number ? n_ : otherwise; }
  /** A whole number's value; `otherwise` for anything else or past 2^53. */
  int64_t whole(int64_t otherwise = 0) const;
  /** The string; empty for anything else. */
  const std::string &str() const;

  /** A field; the absent value when it isn't there or this is no object. */
  const J &operator[](std::string_view key) const;
  const J &operator[](const char *key) const { return (*this)[std::string_view(key)]; }
  const J &at(size_t i) const;
  bool has(std::string_view key) const { return !(*this)[key].none(); }
  size_t size() const { return t_ == T::array ? a_.size() : o_.size(); }

  const std::vector<J> &items() const { return a_; }
  std::vector<J> &items() { return a_; }
  const std::vector<Field> &fields() const { return o_; }

  /** Sets a field (an absent value makes this an object); an absent `v` takes it away. */
  J &set(std::string_view key, J v);
  J &remove(std::string_view key);
  /** The field, made null when it isn't there. */
  J &get(std::string_view key);
  J &push(J v);

  /** Same type, same value; the order of an object's fields doesn't matter. */
  bool operator==(const J &o) const;

 private:
  std::string write(bool sort) const;
  void put(std::string &out, bool sort) const;
  T t_ = T::none;
  bool b_ = false;
  double n_ = 0;
  std::string s_;
  std::vector<J> a_;
  std::vector<Field> o_;
};

/** A JSON string literal; bytes that aren't UTF-8 become U+FFFD. */
std::string quoted(std::string_view s);

}  // namespace rigplug
