// A value, or why there is none: a code (invalid, too-large, bad-signature, api-version, …) and a sentence for people.
#pragma once
#include <optional>
#include <string>
#include <utility>

namespace rigplug {

struct Error {
  std::string code, message;
  explicit operator bool() const { return !code.empty(); }
};

template <class T>
class Result {
 public:
  Result(T v) : v_(std::move(v)) {}
  Result(Error e) : e_(std::move(e)) {}
  explicit operator bool() const { return v_.has_value(); }
  T &operator*() { return *v_; }
  const T &operator*() const { return *v_; }
  T *operator->() { return &*v_; }
  const T *operator->() const { return &*v_; }
  const Error &error() const { return e_; }

 private:
  std::optional<T> v_;
  Error e_;
};

}  // namespace rigplug
