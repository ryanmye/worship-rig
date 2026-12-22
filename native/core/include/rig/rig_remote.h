/*
 * rig_remote.h: the browser remote (remote lane, D34 / D45; native/docs/lanes/REMOTE.md).
 *
 * A small HTTP / WebSocket server for one page (app/remote/index.html) on the local network: off until started,
 * local-network peers only, pairing with a 6-digit code that buys a token kept in memory only, rate limits, and Lock
 * (from the main page's bus state) blocking everything but PANIC. Part of rig_hostkit (no dependency on rig_core).
 *
 * Threading: every function may be called from any thread, except that rig_remote_destroy must not race the others.
 * Callbacks run on the server's own thread (or, for `info`, on the thread whose call changed it): hop to the main
 * queue there. A callback must not call rig_remote_stop / rig_remote_destroy.
 * Returned strings are malloc'd; release them with rig_hostkit_free.
 */
#ifndef RIG_REMOTE_H
#define RIG_REMOTE_H

#include <stddef.h>

#include "rig_hostkit.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct rig_remote rig_remote;

/** A bus command for the main page: `{"v":1,"type":…,"via":"remote"}` (rig.onBusCommand's JSON). */
typedef void (*rig_remote_command_fn)(void *ctx, const char *bus_command_json);
/** What Settings › Remote shows changed: call rig_remote_info_json. */
typedef void (*rig_remote_info_fn)(void *ctx);

RIG_HOSTKIT_API rig_remote *rig_remote_create(rig_remote_command_fn on_command, rig_remote_info_fn on_info, void *ctx);
RIG_HOSTKIT_API void rig_remote_destroy(rig_remote *r);

/** The page served at `/` (UTF-8 HTML; copied). */
RIG_HOSTKIT_API void rig_remote_set_page(rig_remote *r, const char *html, size_t len);

/**
 * Listen on every interface: `port` 0 = the first free of 8450..8459, else exactly `port`. Returns the bound port, or
 * -1 with `*error` (malloc'd, may be NULL) set. Starting a running server returns its port.
 */
RIG_HOSTKIT_API int rig_remote_start(rig_remote *r, int port, char **error);
/** Close every socket; every pairing ends and the code rolls. */
RIG_HOSTKIT_API void rig_remote_stop(rig_remote *r);

/** The main page's bus `state` JSON (rig_bus_check_state's rules). 1 = taken, 0 = invalid (ignored). */
RIG_HOSTKIT_API int rig_remote_publish_state(rig_remote *r, const char *json, size_t len);
/**
 * The main page went away (a reload, a navigation, the WebContent process crashed): forget its state. Phones show
 * "Waiting for the Mac" and every command but PANIC answers 'not-ready' until the next rig_remote_publish_state.
 */
RIG_HOSTKIT_API void rig_remote_clear_state(rig_remote *r);

/**
 * {"on":bool,"port":n,"code":"123456","paired":n,"pausedSec":n,"pairingSec":n,
 *  "addresses":[{"name":"en0","ip":"192.168.1.20"}],"url":"http://…/"|null,"pairUrl":"http://…/#p=123456"|null,
 *  "qr":{"size":n,"modules":"0101…"}|null}
 * pausedSec: pairing paused after too many wrong codes (0 = not paused). pairingSec: seconds left in the pairing
 * window (0 = closed: rig_remote_new_code opens it again). url / pairUrl / qr use the first address (en0 first).
 */
RIG_HOSTKIT_API char *rig_remote_info_json(rig_remote *r);
RIG_HOSTKIT_API void rig_remote_new_code(rig_remote *r);
RIG_HOSTKIT_API void rig_remote_forget_all(rig_remote *r);

/* ---- PHONECARD (Rig 2.7, D92): the controls of a plugin that plays, on both remotes. Nothing is sent to a phone while
 * nothing is published in "list". */

/**
 * What phones may see: {"ack":n,"asleep"?:true,"list":[card…],"can":[{"id","title","name"}…]}, at most 64 KB. `list`: the
 * plugins that play and the ones whose card is open on a phone (these with their "items"); `can`: what a phone's `list`
 * request is answered with (never sent by itself); `ack`: the last message's `n` the cards have seen. 1 = taken.
 */
RIG_HOSTKIT_API int rig_remote_publish_plugins(rig_remote *r, const char *json, size_t len);
/**
 * A phone's message, already checked for who may (Perform Lock and the screen lock refuse a device without Full access),
 * for its rate and its form, and written again: {"do":"input","n","device","id","item","value"?,"seen"?},
 * {"do":"start"|"stop","n","device","id"}, or {"do":"open","ids":[…]}: the cards open on phones now. Which plugin and
 * which item exist is the host's to check. It never counts as the user's input at the Mac. Server thread.
 */
typedef void (*rig_remote_plugin_fn)(void *ctx, const char *msg_json);
/** Only before rig_remote_start: 1 = taken, 0 = running (ignored). */
RIG_HOSTKIT_API int rig_remote_set_plugins(rig_remote *r, rig_remote_plugin_fn on_message, void *ctx);

/* ---- Bus v2 for the full remote (D49; native/docs/lanes/REMOTE-FULL.md §4.7). Off by default: until
 * rig_remote_set_v2(r, 1, …) no device can speak v2 and nothing below has any effect, so the basic page (D34) works
 * exactly as before. Device ids are the server's ("d1", "d2", …); tiers live in memory only and end with the pairing.
 * When v2 is on, rig_remote_info_json also carries "v2":true, "devices":[{"id","name","tier","address","check",
 * "pendingSec"}] and "pending":{"device","name","check","sec"}|null (an Allow request waiting in Settings). */

/**
 * A device message for the main page's remote-host, already gated (tier, Lock, size, rate): `from_json` =
 * {"device","tier","name"} built by the server (never from the message), `msg_json` = what the device sent.
 * Server notices come with "device":null. Server thread: hop to the main queue.
 */
typedef void (*rig_remote_v2_fn)(void *ctx, const char *from_json, const char *msg_json);
/** The hidden switch and the page hook. Only before rig_remote_start: 1 = taken, 0 = running (ignored). */
RIG_HOSTKIT_API int rig_remote_set_v2(rig_remote *r, int enabled, rig_remote_v2_fn on_message, void *ctx);
/** From the main page to every v2 device: snap / patch / ctl / ev / m (REMOTE-FULL §4.7). 1 = taken. */
RIG_HOSTKIT_API int rig_remote_v2_publish(rig_remote *r, const char *json, size_t len);
/** From the main page to one device (acks, get results). 1 = taken. */
RIG_HOSTKIT_API int rig_remote_v2_reply(rig_remote *r, const char *device, const char *json, size_t len);
/**
 * Settings › Remote. allow: a pending request becomes trusted (R2: only this raises a tier; call it only from the
 * Allow click), with the check number for that request: a mismatch (a stale or swapped card) is refused, and so is a
 * second decision within 1 s (a double click on a card that re-rendered; busv2-review S2). Settings lists every
 * request ("requests" in the info JSON, each with its address) and renders names with textContent. `check` is
 * whatever Settings got from the person: today the card's number; if Settings asks them to type or pick the number
 * the phone shows (round 2 N2-4, Ryan's call), it passes what they entered, unchanged. deny: "Not now"
 * (the device may ask again after a cooldown); set_control: "Make control"; remove: unpair one device. 1 = done.
 */
RIG_HOSTKIT_API int rig_remote_allow(rig_remote *r, const char *device, int check);
/**
 * D52: Allow granting at most `scope` ("charts" | "full"; NULL / "" = what the request asks for): Settings' "Charts &
 * notes only" on a full-access request. Never more than the request asks. The same rules as rig_remote_allow. 1 = done.
 */
RIG_HOSTKIT_API int rig_remote_allow_scope(rig_remote *r, const char *device, int check, const char *scope);
/** D52: "Make charts": lower a full-access device to Charts & notes (raising needs a request and Allow). 1 = done. */
RIG_HOSTKIT_API int rig_remote_set_charts(rig_remote *r, const char *device);
/**
 * D52 "Phones can approve" (Settings › Mac › Remote; on by default, Ryan 2026-11-29): with it on a full-access device
 * gets the request list and may Allow / Not now and ask for New code; off, it may not. Any time, any thread.
 */
RIG_HOSTKIT_API void rig_remote_set_phones_can_approve(rig_remote *r, int on);
RIG_HOSTKIT_API int rig_remote_deny(rig_remote *r, const char *device);
RIG_HOSTKIT_API int rig_remote_set_control(rig_remote *r, const char *device);
RIG_HOSTKIT_API int rig_remote_remove(rig_remote *r, const char *device);
/**
 * Round 2 S2-1: end a pairing by the id in info's "basic" list ([{"id":"p3","address","usedSec"}]: phones on the
 * basic page, which are no device). Settings lists them ("basic page · 192.168.1.20") with Remove. 1 = done.
 */
RIG_HOSTKIT_API int rig_remote_remove_pairing(rig_remote *r, const char *pairing_id);
/** The Mac's screen lock (R12): control devices may then only PANIC, as under Perform Lock. */
RIG_HOSTKIT_API void rig_remote_set_screen_locked(rig_remote *r, int locked);
/**
 * The full page's static route (REMOTE-FULL §4.12, §9 step 4): `app_dir` is the bundle's app/ folder (its realpath is
 * the containment root), `build` the id its files are cached under (`/v/<build>/…`, 1–32 of [A-Za-z0-9._-]: the app
 * version, or the bundle's build number). It takes effect only with v2 on as well: then `/` is a tiny browser detector
 * (app/remote/detect.html: iOS 17.5+ / current browsers go to `/full/`, the rest to `/basic/`), `/basic/` the page
 * rig_remote_set_page holds, `/full/` app/remote/full/index.html, `/v/<build>/…` an allowlisted file (js/ but not
 * the engine or the native glue, themes/, fonts/, assets/, icons/, remote/full/, root styles*.css); the connection caps
 * are 24 total / 6 per address and static GETs have their own budget (120/s, burst 800). With v2 off, or app_dir
 * NULL / "", `/` is the basic page exactly as before. Only before rig_remote_start: 1 = taken, 0 = running, no folder
 * or a bad build id (the route is then off).
 */
RIG_HOSTKIT_API int rig_remote_set_static(rig_remote *r, const char *app_dir, const char *build);
/**
 * A device's tier now: 2 = trusted, 1 = control, 3 = charts (D52: Charts & notes; an older caller that knows only 2
 * treats it as control, the safe side), 0 = gone (removed, forgotten, unknown). remote-host reads it when a
 * device's message runs, so a Make control / Remove clicked after the message was queued still counts (busv2-review
 * S6). Any thread.
 */
RIG_HOSTKIT_API int rig_remote_v2_tier(rig_remote *r, const char *device);

#ifdef __cplusplus
}
#endif

#endif /* RIG_REMOTE_H */
