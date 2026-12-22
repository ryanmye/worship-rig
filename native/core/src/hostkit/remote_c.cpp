// rig_remote.h over remote::Server (remote lane, D45). Nothing throws across the C API (hostkit_c.cpp's rule): an
// exception (allocation) becomes the function's documented failure value.
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>

#include "remote_server.h"
#include "rig/rig_remote.h"

struct rig_remote {
  std::atomic<rig_remote_plugin_fn> plugfn{nullptr};  // PHONECARD
  std::atomic<void *> plugctx{nullptr};
  // bus v2 (D49): the page hook, set by rig_remote_set_v2 before start (declared first: the server's hook reads it)
  std::atomic<rig_remote_v2_fn> v2fn{nullptr};
  std::atomic<void *> v2ctx{nullptr};
  rig::hostkit::remote::Server server;
  explicit rig_remote(rig::hostkit::remote::ServerHooks h) : server(std::move(h)) {
    server.setV2Hook([this](const std::string &from, const std::string &msg) {
      const rig_remote_v2_fn f = v2fn.load();
      if (f) f(v2ctx.load(), from.c_str(), msg.c_str());
    });
  }
};

namespace {
char *dup(const std::string &s) {
  char *p = static_cast<char *>(std::malloc(s.size() + 1));
  if (p) std::memcpy(p, s.c_str(), s.size() + 1);
  return p;
}
}  // namespace

extern "C" rig_remote *rig_remote_create(rig_remote_command_fn on_command, rig_remote_info_fn on_info, void *ctx) {
  try {
    rig::hostkit::remote::ServerHooks h;
    if (on_command) h.command = [on_command, ctx](const std::string &json) { on_command(ctx, json.c_str()); };
    if (on_info) h.info = [on_info, ctx] { on_info(ctx); };
    auto self = std::make_shared<rig_remote *>(nullptr);
    h.plugin = [self](const std::string &json) {
      const rig_remote_plugin_fn f = (*self)->plugfn.load();
      if (f) f((*self)->plugctx.load(), json.c_str());
    };
    *self = new rig_remote(std::move(h));
    return *self;
  } catch (...) {
    return nullptr;
  }
}

extern "C" void rig_remote_destroy(rig_remote *r) { delete r; }

extern "C" void rig_remote_set_page(rig_remote *r, const char *html, size_t len) {
  try {
    if (r) r->server.setPage(html ? std::string(html, len) : std::string());
  } catch (...) {
  }
}

extern "C" int rig_remote_set_static(rig_remote *r, const char *app_dir, const char *build) {
  try {
    return r && r->server.setStaticRoot(app_dir ? app_dir : "", build ? build : "") ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

extern "C" int rig_remote_start(rig_remote *r, int port, char **error) {
  if (error) *error = nullptr;
  if (!r || port < 0 || port > 65535) {
    if (error) *error = dup("bad arguments");
    return -1;
  }
  try {
    rig::hostkit::remote::StartOptions o;
    o.port = port;
    std::string err;
    if (!r->server.start(o, &err)) {
      if (error) *error = dup(err);
      return -1;
    }
    return r->server.port();
  } catch (...) {
    if (error) *error = dup("out of memory");
    return -1;
  }
}

extern "C" void rig_remote_stop(rig_remote *r) {
  try {
    if (r) r->server.stop();
  } catch (...) {
  }
}

extern "C" int rig_remote_publish_state(rig_remote *r, const char *json, size_t len) {
  if (!r || !json) return 0;
  try {
    return r->server.publishState(std::string_view(json, len)) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

extern "C" void rig_remote_clear_state(rig_remote *r) {
  try {
    if (r) r->server.clearState();
  } catch (...) {
  }
}

extern "C" char *rig_remote_info_json(rig_remote *r) {
  try {
    return r ? dup(r->server.infoJson()) : nullptr;
  } catch (...) {
    return nullptr;
  }
}

extern "C" void rig_remote_new_code(rig_remote *r) {
  try {
    if (r) r->server.newCode();
  } catch (...) {
  }
}

extern "C" void rig_remote_forget_all(rig_remote *r) {
  try {
    if (r) r->server.forgetAll();
  } catch (...) {
  }
}

// ---- PHONECARD (D92)

extern "C" int rig_remote_set_plugins(rig_remote *r, rig_remote_plugin_fn on_message, void *ctx) {
  if (!r || r->server.running()) return 0;
  r->plugctx = ctx;
  r->plugfn = on_message;
  return 1;
}

extern "C" int rig_remote_publish_plugins(rig_remote *r, const char *json, size_t len) {
  if (!r || !json) return 0;
  try {
    return r->server.publishPlugins(std::string_view(json, len)) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

// ---- bus v2 (D49)

extern "C" int rig_remote_set_v2(rig_remote *r, int enabled, rig_remote_v2_fn on_message, void *ctx) {
  if (!r || r->server.running()) return 0;
  try {
    if (!r->server.setV2Enabled(enabled != 0)) return 0;
    r->v2ctx = ctx;
    r->v2fn = on_message;
    return 1;
  } catch (...) {
    return 0;
  }
}

extern "C" int rig_remote_v2_publish(rig_remote *r, const char *json, size_t len) {
  if (!r || !json) return 0;
  try {
    return r->server.publishV2(std::string_view(json, len)) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

extern "C" int rig_remote_v2_reply(rig_remote *r, const char *device, const char *json, size_t len) {
  if (!r || !device || !json) return 0;
  try {
    return r->server.replyV2(device, std::string_view(json, len)) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

namespace {
template <typename F>
int deviceCall(rig_remote *r, const char *device, F f) {
  if (!r || !device) return 0;
  try {
    return f(std::string(device)) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}
}  // namespace

extern "C" int rig_remote_allow(rig_remote *r, const char *device, int check) {
  return deviceCall(r, device, [r, check](const std::string &d) { return r->server.allowDevice(d, check); });
}

extern "C" int rig_remote_remove_pairing(rig_remote *r, const char *pairing_id) {
  return deviceCall(r, pairing_id, [r](const std::string &p) { return r->server.removePairing(p); });
}

extern "C" int rig_remote_v2_tier(rig_remote *r, const char *device) {
  if (!r || !device) return 0;
  try {
    const auto t = r->server.deviceTier(device);
    if (!t) return 0;
    using rig::hostkit::remote::v2::Tier;
    return *t == Tier::Trusted ? 2 : *t == Tier::Charts ? 3 : 1;
  } catch (...) {
    return 0;
  }
}

extern "C" int rig_remote_allow_scope(rig_remote *r, const char *device, int check, const char *scope) {
  using rig::hostkit::remote::v2::Tier;
  std::optional<Tier> grant;
  if (scope && *scope) {
    grant = rig::hostkit::remote::v2::scopeTier(scope);
    if (!grant) return 0;
  }
  return deviceCall(r, device, [r, check, grant](const std::string &d) {
    return r->server.allowDeviceAs(d, check, grant);
  });
}

extern "C" int rig_remote_set_charts(rig_remote *r, const char *device) {
  return deviceCall(r, device, [r](const std::string &d) { return r->server.setDeviceCharts(d); });
}

extern "C" void rig_remote_set_phones_can_approve(rig_remote *r, int on) {
  try {
    if (r) r->server.setPhonesCanApprove(on != 0);
  } catch (...) {
  }
}

extern "C" int rig_remote_deny(rig_remote *r, const char *device) {
  return deviceCall(r, device, [r](const std::string &d) { return r->server.denyDevice(d); });
}

extern "C" int rig_remote_set_control(rig_remote *r, const char *device) {
  return deviceCall(r, device, [r](const std::string &d) { return r->server.setDeviceControl(d); });
}

extern "C" int rig_remote_remove(rig_remote *r, const char *device) {
  return deviceCall(r, device, [r](const std::string &d) { return r->server.removeDevice(d); });
}

extern "C" void rig_remote_set_screen_locked(rig_remote *r, int locked) {
  try {
    if (r) r->server.setScreenLocked(locked != 0);
  } catch (...) {
  }
}
