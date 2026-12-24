// The self-test's rows for the phone remote: Settings switches it on, a phone on 127.0.0.1 opens the page, pairs, changes
// the song and stops everything, the full page is served, and off is off. The main phase; nothing is saved.
#include <winsock2.h>
#include <ws2tcpip.h>

#include "app.h"
#include "selftest.h"

namespace rigwin {
namespace {

struct Answer {
  int status = 0;  // 0 = nobody there
  std::string body;
};

Answer http(int port, const std::string &method, const std::string &path, const std::string &body = "", const std::string &token = "") {
  WSADATA d;
  WSAStartup(MAKEWORD(2, 2), &d);
  Answer r;
  const SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) return r;
  const DWORD wait = 5000;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&wait), sizeof wait);
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(static_cast<u_short>(port));
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(s, reinterpret_cast<const sockaddr *>(&a), sizeof a) == 0) {
    std::string q1 = method + " " + path + " HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(port) + "\r\n";
    if (!token.empty()) q1 += "X-Rig-Token: " + token + "\r\n";
    if (!body.empty()) q1 += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
    q1 += "\r\n" + body;
    send(s, q1.data(), static_cast<int>(q1.size()), 0);
    std::string in;
    char buf[8192];
    for (int n = 0; (n = recv(s, buf, sizeof buf, 0)) > 0;) in.append(buf, static_cast<size_t>(n));
    const size_t cut = in.find("\r\n\r\n");
    if (in.size() > 12 && cut != std::string::npos) {
      r.status = std::atoi(in.c_str() + 9);
      r.body = in.substr(cut + 4);
    }
  }
  closesocket(s);
  return r;
}

}  // namespace

void SelfTest::remote() {
  std::string e;
  const std::string on = js("return await window.rig.remote.setEnabled(true);", 10000, &e);
  const Json i(on);
  const int port = static_cast<int>(jnum(i.root(), "port", 0));
  const std::string code = jstr(i.root(), "code");
  row("remote-on", jbool(i.root(), "on") && port >= 8450 && port <= 8459 && code.size() == 6 && jget(i.root(), "qr"),
      e.empty() ? "port " + std::to_string(port) + ", " + jstr(i.root(), "url", "no address on this machine") : e);
  if (!port) return;

  const Answer page = http(port, "GET", "/");
  row("remote-page", page.status == 200 && page.body.find("Settings › PC › Remote") != std::string::npos,
      std::to_string(page.status) + ", " + std::to_string(page.body.size()) + " bytes" +
          (page.body.find("the Mac.") != std::string::npos ? ", still in the Mac's words" : ""));

  js("window.__rig.ctx.openSettings({ section: 'remote' }); await new Promise((r) => setTimeout(r, 900));", 5000, &e);
  const std::string seen = js("const t = document.querySelector('[data-testid=\"settings-remote\"]');"
                              "const c = t && t.querySelector('canvas');"
                              "return t ? { text: t.innerText.slice(0, 5000), qr: !!c && !c.hidden && c.width > 60 } : null;", 5000, &e);
  picture("settings-remote");
  js("window.__rig.ctx.closeSettings();", 5000);
  const Json s(seen);
  const std::string text = jstr(s.root(), "text");
  std::string wrong = e;
  if (text.find(code) == std::string::npos) wrong += " no code;";
  if (!jbool(s.root(), "qr")) wrong += " no QR code;";
  if (const size_t mac = text.find("Mac"); mac != std::string::npos) wrong += " says Mac: ..." + text.substr(mac > 60 ? mac - 60 : 0, 120) + ";";
  const size_t from = text.find("On a phone");
  row("remote-settings", wrong.empty(), wrong + (from == std::string::npos ? text : text.substr(from)).substr(0, 700));

  const Json t(http(port, "POST", "/api/pair", "{\"code\":\"" + code + "\"}").body);
  const std::string token = jstr(t.root(), "token");
  const std::string before = js("return window.__rig.controller._debug().appliedId;", 5000);
  const Answer cmd = http(port, "POST", "/api/cmd", R"({"cmd":"nextSong","id":"t1"})", token);
  std::string after = before;
  for (int k = 0; k < 40 && after == before; ++k) {
    std::this_thread::sleep_for(std::chrono::milliseconds(250));
    after = js("return window.__rig.controller._debug().appliedId;", 5000);
  }
  const std::string paired = js("return (await window.rig.remote.info()).paired;", 5000);
  row("remote-command", token.size() == 32 && cmd.status == 200 && after != before && paired == "1",
      "a phone paired (" + paired + ") and asked for the next song: " + std::to_string(cmd.status) + " " + cmd.body.substr(0, 100) + ", " + before + " -> " + after);
  const Answer panic = http(port, "POST", "/api/cmd", R"({"cmd":"panic","id":"t2"})", token);
  row("remote-panic", panic.status == 200, std::to_string(panic.status) + " " + panic.body.substr(0, 100));

  const Json f(js("return await window.rig.remote.setFullRemote(true);", 10000, &e));
  const int port2 = static_cast<int>(jnum(f.root(), "port", 0));
  const Answer full = http(port2, "GET", "/full/");
  const size_t v = full.body.find("\"/v/");
  const std::string file = v == std::string::npos ? "" : full.body.substr(v + 1, full.body.find('"', v + 1) - v - 1);
  const Answer part = file.empty() ? Answer{} : http(port2, "GET", file);
  const Answer kept = http(port2, "GET", (file.empty() ? "/v/x" : file.substr(0, file.find('/', 3))) + "/js/native-shell/40-bus.js");
  row("remote-full", jbool(f.root(), "v2") && full.status == 200 && part.status == 200 && kept.status == 404,
      e.empty() ? "/full/ " + std::to_string(full.status) + ", " + file + " " + std::to_string(part.status) + ", the app's own scripts " +
                      std::to_string(kept.status) : e);

  js("await window.rig.remote.setFullRemote(false); await window.rig.remote.setEnabled(false);", 10000, &e);
  const Answer off = http(port2, "GET", "/");
  row("remote-off", off.status == 0, off.status ? "still answers " + std::to_string(off.status) : "nobody answers on the port");
}

}  // namespace rigwin
