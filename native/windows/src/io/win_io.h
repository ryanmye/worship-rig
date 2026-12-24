// Audio, MIDI and m4a decoding for the Windows app: the seam between src/io and src/shell.
//
// Order: win_io_create, win_io_fill_host (into the rig_host of rig_config), rig_create, win_io_attach, ...,
// win_io_detach, rig_destroy, win_io_destroy. All from one thread (the app's main thread is fine: nothing here blocks
// for long except detach, which waits for the device to close). Strings are UTF-8.
#pragma once
#include <string>

#include "rig/rig_engine.h"

struct WinIo;

struct WinIoOptions {
  bool null_audio = false;  // no sound card: a clock drives the engine (tests, the self-test on a build machine)
  bool null_midi = false;   // no ports, and Windows' MIDI is never touched
  void (*log)(void *ctx, const char *utf8) = nullptr;  // one line without a newline; from any thread but the audio one
  void *log_ctx = nullptr;
};

/** Never NULL. No sound card or no MIDI is not a failure: the app runs, and the page and the log say so. */
WinIo *win_io_create(const WinIoOptions &);
/** Sets audio_*, midi_listen, midi_send, decode_file, free_decoded, stream_* and host_time_ns (and `user`, which they
 *  need); leaves struct_size and anything else alone. It must be a whole rig_host (struct_size). */
void win_io_fill_host(WinIo *, rig_host *);
/** After rig_create: reports the ports, then device notices begin. */
void win_io_attach(WinIo *, rig_engine *);
/** Before rig_destroy: closes the device and the ports; nothing calls the engine after it returns. Idempotent. */
void win_io_detach(WinIo *);
void win_io_destroy(WinIo *);
/** JSON for "Copy details": device, driver mode, rate, buffer granted, ports, errors. Any thread. */
std::string win_io_diag(WinIo *);
