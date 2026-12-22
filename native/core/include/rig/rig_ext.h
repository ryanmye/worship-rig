/*
 * rig_ext.h: external instruments (AUHOST, D90). The shell renders an instrument the core can't (an Audio Unit on the
 * Mac) and feeds it to a slot; the core never calls it. One rig_ext_source per instrument in a place.
 *
 *   core, audio thread:  MIDI events and "frames wanted" into the source, wake(); audio of `latency` frames ago out
 *   shell, one render thread per source:  rig_ext_next() -> render -> rig_ext_push()
 *
 * Reference counted: open() hands the shell one reference (rig_ext_release when done with it, on any thread but the
 * audio thread), the core's unit holds its own. Everything works after rig_destroy, as a no-op.
 */
#ifndef RIG_EXT_H
#define RIG_EXT_H

#include <rig/rig_engine.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct rig_ext_source rig_ext_source;

/** Longest block rig_ext_next hands out, and events in one block. */
#define RIG_EXT_MAX_FRAMES 512
#define RIG_EXT_MAX_EVENTS 256

typedef struct rig_ext_open_info {
  uint32_t struct_size;
  uint32_t id;          /**< the source's number: `ext` events name it, the page asks for its window by it */
  const char *type;     /**< the song's instrument.type ("au") */
  const char *instrument; /**< instrument.id */
  const char *state;    /**< instrument.state (opaque; "" = none) */
  double sample_rate;
} rig_ext_open_info;

/** Called on the core's control or build thread; must return at once (load elsewhere). Strings: during the call. */
typedef struct rig_ext_host {
  uint32_t struct_size;
  void *user;
  /** A place wants this instrument. Later: rig_ext_ready or rig_ext_failed. */
  void (*open)(void *user, rig_ext_source *src, const rig_ext_open_info *info);
  /** The place is done with it (the shell still releases its reference). */
  void (*close)(void *user, uint32_t id);
  /** The device's rate changed: stop rendering, set up again at it, rig_ext_ready. */
  void (*rate)(void *user, uint32_t id, double sample_rate);
  /** The song's tempo in BPM (0 = none), for instruments that follow one. Told when it changes. May be NULL. */
  void (*tempo)(void *user, double bpm);
} rig_ext_host;

/** Install (or with NULL take away) the host. Before the first `prepare`. [any] */
RIG_API rig_status rig_ext_install(rig_engine *e, const rig_ext_host *host);

/**
 * The instrument can play. Returns the epoch the render thread passes to next / push; an older epoch's thread gets -1
 * and ends (call this only when the one before has ended). `wake` is called from the audio thread when frames are wanted:
 * a semaphore signal, nothing else; the first call's is kept for the source's life. 0 = the engine is gone. `own_latency` = the instrument's own, in frames (only reported). [any but audio]
 */
RIG_API uint32_t rig_ext_ready(rig_ext_source *s, void (*wake)(void *arg), void *arg, uint32_t own_latency);

/** It can't play (now): `reason` = "missing" | "failed" | "crashed" | "hung" | "off". Silent until the next
 *  rig_ext_ready. [any but audio; the render thread too] */
RIG_API void rig_ext_failed(rig_ext_source *s, const char *reason);

/** Its settings changed (its window): the song's `state` from now on, in an `ext` event to the page. [any but audio] */
RIG_API void rig_ext_state(rig_ext_source *s, const char *state);

typedef struct rig_ext_event {
  uint32_t offset; /**< frame inside the block */
  uint8_t reset;   /**< 1 = drop everything that sounds (PANIC); bytes unused */
  uint8_t bytes[3];
} rig_ext_event;

typedef struct rig_ext_block {
  uint32_t frames;
  uint32_t event_count;
  rig_ext_event events[RIG_EXT_MAX_EVENTS];
} rig_ext_block;

/** The next block to render: 1 = `b` is filled, 0 = nothing wanted now (wait for wake), -1 = this epoch is over.
 *  One thread per source. [rt] */
RIG_API int rig_ext_next(rig_ext_source *s, uint32_t epoch, rig_ext_block *b);
/** The audio of the block rig_ext_next gave (two planes of b->frames). [rt] */
RIG_API void rig_ext_push(rig_ext_source *s, uint32_t epoch, const float *left, const float *right);

typedef struct rig_ext_stats {
  uint32_t struct_size;
  uint32_t latency;  /**< frames the core reads behind */
  uint32_t late;     /**< times audio was not there in time */
  uint32_t behind;   /**< frames wanted and not delivered: a hung instrument's grows */
  uint64_t rendered; /**< frames delivered */
} rig_ext_stats;
RIG_API void rig_ext_get_stats(const rig_ext_source *s, rig_ext_stats *out);

/** Give the shell's reference back. NULL is a no-op. [any but audio] */
RIG_API void rig_ext_release(rig_ext_source *s);

#ifdef __cplusplus
}
#endif
#endif
