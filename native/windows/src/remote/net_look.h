// Can phones reach a program on this PC: what Windows' firewall and the kind of the network say. Windows only.
#pragma once
#include <string>

namespace rigwin {

struct NetLook {
  std::string firewall;  // "allowed", "blocked" (a rule refuses this program), "none" (no rule yet), "off", "unknown"
  std::string network;   // "private", "public", "domain", "none", "unknown"
};
/** Reads only. Takes up to a second: not on the UI thread. `exe`: this program's path. */
NetLook lookAtNetwork(const std::wstring &exe);
/** Is this session's screen locked? false when Windows doesn't say. */
bool sessionLocked();

}  // namespace rigwin
