// rig_host.decode_file on Windows: AAC, ALAC and what else Media Foundation reads, as float planes at the file's rate.
#pragma once
#include "io_common.h"

namespace winio {

/** 0 = done; else `err` says why. Any thread. */
int decodeFile(const char *path, rig_decoded_audio *out, std::string *err);
void freeDecoded(rig_decoded_audio *a);
/** False on a Windows without Media Foundation (the "N" editions before the Media Feature Pack). */
bool decoderThere();

}  // namespace winio
