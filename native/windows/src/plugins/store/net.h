// The two ways the store reaches the network: a small answer, and a file. No cookies, no cache, no sign-in; a redirect only
// where the caller allows it. WinHTTP on Windows (net_win.cpp); the tests bring their own.
#pragma once
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>

namespace rigplug {

struct Answer {
  int status = 0;  // 0: none came, and `why` says it
  std::string body, why;
  std::string rateRemaining;  // GitHub's X-RateLimit-Remaining
};

class Net {
 public:
  using Allowed = std::function<bool(const std::string &url)>;
  virtual ~Net() = default;
  /** Blocks; at most `maxBytes`, in `seconds` all together. */
  virtual Answer get(const std::string &url, const std::string &userAgent, const std::string &accept, const Allowed &allowed,
                     std::size_t maxBytes, int seconds) = 0;
  /** Blocks; "" = `file` holds it all. A dropped line is taken up again up to `retries` times, where it stopped. */
  virtual std::string download(const std::string &url, const std::string &userAgent, const Allowed &allowed,
                               const std::filesystem::path &file, std::int64_t maxBytes, int retries,
                               const std::atomic<bool> &cancelled,
                               const std::function<void(std::int64_t got)> &progress) = 0;
};

/** The real one; nullptr where there is none (not on Windows). */
std::shared_ptr<Net> systemNet();

}  // namespace rigplug
