// rig-remote-dev (remote lane, D45): the browser remote's real server without the Mac app, for the Playwright test of
// app/remote/index.html (test/phase2/remote) and for trying the page from a phone on Linux. The main page's side is
// stdin / stdout, one line each:
//   in:  state <bus state json>   publish a state          out: ready <port>          listening
//        clear                    the main page went away       cmd <bus command json>  a command for the main page
//        code                     roll the pairing code
//        forget                   end every pairing             info <info json>        after `info`, and on changes
//        info                     print the info JSON
//        stop                     stop and exit
//        plugins <json>           PHONECARD: rig_remote_publish_plugins       plugin <json>  a phone's message
//   bus v2 (D49; only with --v2, the hidden switch):
//   in:  v2pub <json>             snap / patch / ctl / ev / m   out: v2 {"from":{…},"msg":{…}}  a device message
//        v2reply <device> <json>  to one device                      or a server notice (from.device null)
//        allow <device> <check> | deny | control | remove <device>   Settings › Remote (busv2-review S2)
//        allow <device> <check> charts|full   D52: Allow granting at most that scope
//        charts <device>          D52: Make charts (lower full access)
//        phonesapprove 0|1        D52: Settings' "Phones can approve"
//        tier <device>            prints "tier <device> control|charts|trusted|gone" (rig_remote_v2_tier, S6)
//        unpair <pairing id>      a "basic" pairing (round 2 S2-1, rig_remote_remove_pairing)
//        screenlock 0|1           the Mac's screen lock
// Usage: rig-remote-dev --page app/remote/index.html [--bind 127.0.0.1] [--port N | --any-port]
//        [--long-poll-ms N] [--ws-auth-ms N] [--v2] [--static app [--build ID]]
// --static (REMOTE-FULL §4.12; with --v2): the full page's static route over that app/ folder (`/` detects, `/basic/`,
// `/full/`, `/v/<build>/…`); --build defaults to "dev".
// --bind defaults to 127.0.0.1 (this is a test tool); pass --bind "" to listen everywhere, as the app does.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>

#include "remote_server.h"

using namespace rig::hostkit::remote;

namespace {
std::mutex outMu;
void out(const std::string &line) {
  std::lock_guard<std::mutex> g(outMu);
  std::cout << line << '\n' << std::flush;
}
}  // namespace

int main(int argc, char **argv) {
  std::string pagePath, bind = "127.0.0.1", staticDir, build = "dev";
  bool v2 = false;
  StartOptions opt;
  ServerTimeouts to;
  for (int i = 1; i < argc; ++i) {
    const std::string a = argv[i];
    auto next = [&]() -> std::string { return i + 1 < argc ? argv[++i] : std::string(); };
    if (a == "--page") pagePath = next();
    else if (a == "--bind") bind = next();
    else if (a == "--port") opt.port = std::stoi(next());
    else if (a == "--any-port") opt.anyPort = true;
    else if (a == "--long-poll-ms") to.longPollMs = std::stoll(next());
    else if (a == "--ws-auth-ms") to.wsAuthMs = std::stoll(next());
    else if (a == "--v2") v2 = true;
    else if (a == "--static") staticDir = next();
    else if (a == "--build") build = next();
    else {
      std::fprintf(stderr, "unknown option %s\n", a.c_str());
      return 2;
    }
  }
  opt.bind = bind;
  Server *srv = nullptr;
  Server server(ServerHooks{[](const std::string &c) { out("cmd " + c); },
                            [&srv] {
                              if (srv) out("info " + srv->infoJson());
                            },
                            [](const std::string &m) { out("plugin " + m); }},
                Limits{}, to);
  server.setV2Enabled(v2);
  if (!staticDir.empty() && !server.setStaticRoot(staticDir, build)) {
    std::fprintf(stderr, "bad --static folder or --build id\n");
    return 2;
  }
  server.setV2Hook([](const std::string &from, const std::string &msg) {
    out("v2 {\"from\":" + from + ",\"msg\":" + msg + "}");
  });
  if (!pagePath.empty()) {
    std::ifstream f(pagePath, std::ios::binary);
    if (!f) {
      std::fprintf(stderr, "cannot read %s\n", pagePath.c_str());
      return 1;
    }
    std::stringstream ss;
    ss << f.rdbuf();
    server.setPage(ss.str());
  }
  std::string err;
  if (!server.start(opt, &err)) {
    std::fprintf(stderr, "start failed: %s\n", err.c_str());
    return 1;
  }
  srv = &server;
  out("ready " + std::to_string(server.port()));
  for (std::string line; std::getline(std::cin, line);) {
    if (line.rfind("state ", 0) == 0) {
      if (!server.publishState(line.substr(6))) out("error invalid state");
    } else if (line.rfind("plugins ", 0) == 0) {
      if (!server.publishPlugins(line.substr(8))) out("error plugins refused");
    } else if (line == "clear") {
      server.clearState();
    } else if (line == "code") {
      server.newCode();
    } else if (line == "forget") {
      server.forgetAll();
    } else if (line == "info") {
      out("info " + server.infoJson());
    } else if (line.rfind("v2pub ", 0) == 0) {
      if (!server.publishV2(line.substr(6))) out("error v2pub refused");
    } else if (line.rfind("v2reply ", 0) == 0) {
      const std::string rest = line.substr(8);
      const auto sp = rest.find(' ');
      if (sp == std::string::npos || !server.replyV2(rest.substr(0, sp), rest.substr(sp + 1))) {
        out("error v2reply refused");
      }
    } else if (line.rfind("allow ", 0) == 0) {
      const std::string rest = line.substr(6);
      const auto sp = rest.find(' ');
      const int check = sp == std::string::npos ? -1 : std::atoi(rest.c_str() + sp + 1);
      const auto sp2 = sp == std::string::npos ? std::string::npos : rest.find(' ', sp + 1);
      std::optional<v2::Tier> grant;  // D52: "allow d1 47 charts"
      if (sp2 != std::string::npos) grant = v2::scopeTier(rest.substr(sp2 + 1));
      if (sp2 != std::string::npos && !grant) out("error allow refused");
      else if (!server.allowDeviceAs(rest.substr(0, sp), check, grant)) out("error allow refused");
    } else if (line.rfind("charts ", 0) == 0) {
      if (!server.setDeviceCharts(line.substr(7))) out("error charts refused");
    } else if (line.rfind("phonesapprove ", 0) == 0) {
      server.setPhonesCanApprove(line.substr(14) == "1");
    } else if (line.rfind("unpair ", 0) == 0) {
      if (!server.removePairing(line.substr(7))) out("error unpair refused");
    } else if (line.rfind("tier ", 0) == 0) {
      const auto t = server.deviceTier(line.substr(5));
      out("tier " + line.substr(5) + " " + (t ? v2::tierName(*t) : "gone"));
    } else if (line.rfind("deny ", 0) == 0) {
      if (!server.denyDevice(line.substr(5))) out("error deny refused");
    } else if (line.rfind("control ", 0) == 0) {
      if (!server.setDeviceControl(line.substr(8))) out("error control refused");
    } else if (line.rfind("remove ", 0) == 0) {
      if (!server.removeDevice(line.substr(7))) out("error remove refused");
    } else if (line.rfind("screenlock ", 0) == 0) {
      server.setScreenLocked(line.substr(11) == "1");
    } else if (line == "stop") {
      break;
    }
  }
  srv = nullptr;
  server.stop();
  return 0;
}
