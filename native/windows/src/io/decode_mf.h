// rig_host.decode_file on Windows: AAC, ALAC and what else Media Foundation reads, as float planes at the file's rate.
#pragma once
#include "io_common.h"

namespace winio {

struct DecodeInfo {      // for the tests
  bool keepAll = false;  // in: what the decoder gives, run-in and filling included
  std::uint64_t got = 0; // out: frames the decoder gave
  std::int64_t firstFrame = 0;  // out: where in the file it says the first one is
};
/** 0 = done; else `err` says why. Any thread. */
int decodeFile(const char *path, rig_decoded_audio *out, std::string *err, DecodeInfo *info = nullptr);
void freeDecoded(rig_decoded_audio *a);
/** False on a Windows without Media Foundation (the "N" editions before the Media Feature Pack). */
bool decoderThere();

/**
 * rig_host.stream_*: a long recording in pieces, M4A, AAC, MP3, FLAC (WAV and AIFF are the engine's own business). The
 * frames are those decodeFile gives. Mono or stereo only, as on the Mac: on -1, `out->channels` still tells how many.
 */
int streamOpen(const char *path, rig_stream_info *out, std::string *err);
std::int64_t streamRead(void *cookie, float *const *out, std::uint32_t frames);
int streamSeek(void *cookie, std::uint64_t frame);
void streamClose(void *cookie);

}  // namespace winio
