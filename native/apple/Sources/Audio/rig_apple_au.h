/*
 * rig_apple_au: the render thread of one Audio Unit instrument (AUHOST, D90; macOS). Plain C and Objective-C so the
 * loop holds no Swift: rig_ext_next -> the unit's MIDI and render blocks -> rig_ext_push. The unit lives in its own
 * process (RigAudioUnits loads it so); when that dies the render block answers with an error and the thread ends.
 */
#ifndef RIG_APPLE_AU_H
#define RIG_APPLE_AU_H

#include <TargetConditionals.h>
#if TARGET_OS_OSX
#import <AudioToolbox/AudioToolbox.h>
#include <rig/rig_ext.h>

NS_ASSUME_NONNULL_BEGIN

typedef struct rig_apple_au rig_apple_au;

/** One per source, for its whole life: holds the semaphore the core's audio thread signals. Never NULL. */
rig_apple_au *rig_apple_au_create(rig_ext_source *src);

/** Before `au` allocates its render resources: it can ask for the song's tempo and beat. */
void rig_apple_au_follow(rig_apple_au *a, AUAudioUnit *au);

/** After it has: a few silent blocks, so the first note doesn't wait for memory to be touched. On the caller's thread. */
OSStatus rig_apple_au_warm(AUAudioUnit *au, uint32_t channels);

/** How long the unit has been at one block, ms (0 = it isn't rendering): more than a second is a hang. [any] */
double rig_apple_au_busy_ms(rig_apple_au *a);

/**
 * Say "ready" to the core and start rendering `au` (render resources allocated, output `channels` 1 or 2, planar
 * float). `buffer_frames`: the device's, for the thread's deadline. `failed` is called once on the render thread if the
 * unit's process is gone or it keeps failing. 0 = the engine is gone or no thread.
 */
int rig_apple_au_start(rig_apple_au *a, AUAudioUnit *au, uint32_t channels, double sample_rate, uint32_t buffer_frames,
                       void (^failed)(OSStatus err));

/** The song's tempo for every unit that follows one (0 = none said: 120). [any] */
void rig_apple_au_tempo(double bpm);

/** End the render thread. 1 = it has ended; 0 = it hangs in the unit's process (left behind; never free `a` then). */
int rig_apple_au_stop(rig_apple_au *a);

/** After a stop() that answered 1, and once the core has closed the source. */
void rig_apple_au_free(rig_apple_au *a);

/** Render time per block, for the self-test's measurement: average and worst, in microseconds; resets both. */
void rig_apple_au_times(rig_apple_au *a, double *avg_us, double *max_us);

NS_ASSUME_NONNULL_END
#endif
#endif
