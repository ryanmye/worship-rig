// Stub: the seam compiles and links; the engine runs without a device (see win_io.h).
#include "win_io.h"

struct WinIo {
  WinIoOptions o;
};

WinIo *win_io_create(const WinIoOptions &o) { return new WinIo{o}; }
void win_io_fill_host(WinIo *, rig_host *) {}
void win_io_attach(WinIo *, rig_engine *) {}
void win_io_detach(WinIo *) {}
void win_io_destroy(WinIo *io) { delete io; }
std::string win_io_diag(WinIo *) { return "{\"stub\":true}"; }
