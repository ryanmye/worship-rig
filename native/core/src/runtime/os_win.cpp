#include "runtime/os_win.h"

#if defined(_WIN32)
#include <windows.h>
#include <timeapi.h>

namespace rig::win {

void background(bool on) {
  SetThreadPriority(GetCurrentThread(), on ? THREAD_PRIORITY_BELOW_NORMAL : THREAD_PRIORITY_NORMAL);
}

FineTimers::FineTimers() {
  timeBeginPeriod(1);
}
FineTimers::~FineTimers() {
  timeEndPeriod(1);
}

}  // namespace rig::win
#endif
