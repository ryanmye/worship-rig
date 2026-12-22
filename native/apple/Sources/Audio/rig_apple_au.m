/* See rig_apple_au.h. */
#include "rig_apple_au.h"

#if TARGET_OS_OSX
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/thread_policy.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#include "rig_apple_audio.h"

struct rig_apple_au {
  rig_ext_source *src;
  semaphore_t wake; /* signalled by the audio thread: a wanted quantum */
  semaphore_t ended;
  atomic_int stop;
  int running; /* start / stop callers only */
  uint32_t epoch;
  uint32_t channels;
  double sample_rate;
  uint32_t buffer_frames;
  void *au;     /* AUAudioUnit, retained for the thread */
  void *failed; /* the block, retained */
  atomic_uint_fast64_t ticks, blocks, worst;
  _Atomic double beat; /* since it began, at the tempos it had */
};

static _Atomic double tempo_bpm = 0;

void rig_apple_au_tempo(double bpm) {
  atomic_store(&tempo_bpm, bpm > 0 ? bpm : 0);
}

static void on_wake(void *arg) {
  semaphore_signal(((rig_apple_au *)arg)->wake);
}

static void set_deadline(double sample_rate, uint32_t frames) {
  const double ns = 1e9 * (double)(frames < 64 ? 64 : frames) / sample_rate;
  thread_time_constraint_policy_data_t p;
  p.period = (uint32_t)rig_apple_ns_to_host((uint64_t)ns);
  p.computation = (uint32_t)rig_apple_ns_to_host((uint64_t)(ns * 0.5));
  p.constraint = (uint32_t)rig_apple_ns_to_host((uint64_t)(ns * 0.9));
  p.preemptible = 1;
  thread_policy_set(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY, (thread_policy_t)&p,
                    THREAD_TIME_CONSTRAINT_POLICY_COUNT);
}

static void *run(void *arg) {
  rig_apple_au *a = (rig_apple_au *)arg;
  pthread_setname_np("rig.au.render");
  set_deadline(a->sample_rate, a->buffer_frames);
  @autoreleasepool {
    AUAudioUnit *au = (__bridge_transfer AUAudioUnit *)a->au;
    void (^failed)(OSStatus) = (__bridge_transfer void (^)(OSStatus))a->failed;
    a->au = a->failed = NULL;
    AURenderBlock render = au.renderBlock;
    AUScheduleMIDIEventBlock midi = au.scheduleMIDIEventBlock;
    static _Thread_local float buf[2][RIG_EXT_MAX_FRAMES];
    rig_ext_block *b = (rig_ext_block *)calloc(1, sizeof *b);
    union {
      AudioBufferList list;
      uint8_t bytes[sizeof(AudioBufferList) + sizeof(AudioBuffer)];
    } out;
    AudioTimeStamp ts;
    memset(&ts, 0, sizeof ts);
    ts.mFlags = kAudioTimeStampSampleTimeValid;
    int bad = 0;
    while (b && !atomic_load_explicit(&a->stop, memory_order_acquire)) {
      const int r = rig_ext_next(a->src, a->epoch, b);
      if (r < 0) break;
      if (r == 0) {
        semaphore_wait(a->wake);
        continue;
      }
      const uint64_t t0 = mach_absolute_time();
      for (uint32_t i = 0; i < b->event_count; i++) {
        const rig_ext_event *e = &b->events[i];
        if (e->reset) {
          [au reset];
          continue;
        }
        const uint8_t st = e->bytes[0] & 0xf0;
        if (midi) midi((AUEventSampleTime)ts.mSampleTime + e->offset, 0, st == 0xc0 || st == 0xd0 ? 2 : 3, e->bytes);
      }
      out.list.mNumberBuffers = a->channels;
      for (uint32_t c = 0; c < a->channels; c++) {
        out.list.mBuffers[c].mNumberChannels = 1;
        out.list.mBuffers[c].mDataByteSize = b->frames * (uint32_t)sizeof(float);
        out.list.mBuffers[c].mData = buf[c];
      }
      AudioUnitRenderActionFlags flags = 0;
      const OSStatus st = render(&flags, &ts, b->frames, 0, &out.list, nil);
      ts.mSampleTime += b->frames;
      const double bpm = atomic_load_explicit(&tempo_bpm, memory_order_relaxed);
      const double beat = atomic_load_explicit(&a->beat, memory_order_relaxed);
      atomic_store_explicit(&a->beat, beat + b->frames / a->sample_rate * (bpm > 0 ? bpm : 120) / 60, memory_order_relaxed);
      if (st != noErr || (flags & kAudioUnitRenderAction_OutputIsSilence)) memset(buf, 0, sizeof buf);
      const float *l = st == noErr && out.list.mBuffers[0].mData ? (const float *)out.list.mBuffers[0].mData : buf[0];
      const float *q = a->channels > 1 && st == noErr && out.list.mBuffers[1].mData
                           ? (const float *)out.list.mBuffers[1].mData
                           : (a->channels > 1 ? buf[1] : l);
      if (flags & kAudioUnitRenderAction_OutputIsSilence) {
        l = buf[0];
        q = buf[1];
      }
      rig_ext_push(a->src, a->epoch, l, q);
      const uint64_t dt = mach_absolute_time() - t0;
      atomic_fetch_add_explicit(&a->ticks, dt, memory_order_relaxed);
      atomic_fetch_add_explicit(&a->blocks, 1, memory_order_relaxed);
      if (dt > atomic_load_explicit(&a->worst, memory_order_relaxed))
        atomic_store_explicit(&a->worst, dt, memory_order_relaxed);
      /* its process is gone (-66749), or it has refused every block for a while */
      bad = st == noErr ? 0 : bad + 1;
      if (st == kAudioComponentErr_InstanceInvalidated || bad > 200) {
        if (!atomic_load_explicit(&a->stop, memory_order_acquire)) failed(st);
        break;
      }
    }
    free(b);
  }
  semaphore_signal(a->ended);
  return NULL;
}

rig_apple_au *rig_apple_au_create(rig_ext_source *src) {
  rig_apple_au *a = (rig_apple_au *)calloc(1, sizeof *a);
  if (!a) abort();
  a->src = src;
  semaphore_create(mach_task_self(), &a->wake, SYNC_POLICY_FIFO, 0);
  semaphore_create(mach_task_self(), &a->ended, SYNC_POLICY_FIFO, 0);
  return a;
}

int rig_apple_au_start(rig_apple_au *a, AUAudioUnit *au, uint32_t channels, double sample_rate, uint32_t buffer_frames,
                       void (^failed)(OSStatus err)) {
  if (a->running && !rig_apple_au_stop(a)) return 0;
  atomic_store(&a->stop, 0);
  a->channels = channels < 2 ? 1 : 2;
  a->sample_rate = sample_rate;
  a->buffer_frames = buffer_frames;
  const double own = au.latency * sample_rate;
  a->epoch = rig_ext_ready(a->src, on_wake, a, own > 0 && own < 1e6 ? (uint32_t)own : 0);
  if (!a->epoch) return 0;
  /* asked by the unit while it renders, on this thread: beats run on from its start, there is no transport to follow */
  au.musicalContextBlock = ^BOOL(double *tempo, double *num, NSInteger *den, double *beat, NSInteger *next, double *bar) {
    const double bpm = atomic_load_explicit(&tempo_bpm, memory_order_relaxed);
    const double at = atomic_load_explicit(&a->beat, memory_order_relaxed);
    if (tempo) *tempo = bpm > 0 ? bpm : 120;
    if (num) *num = 4;
    if (den) *den = 4;
    if (beat) *beat = at;
    if (next) *next = 0;
    if (bar) *bar = (double)((int64_t)at / 4 * 4);
    return YES;
  };
  a->au = (__bridge_retained void *)au;
  a->failed = (__bridge_retained void *)[failed copy];
  pthread_t t;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  const int err = pthread_create(&t, &attr, run, a);
  pthread_attr_destroy(&attr);
  if (err) {
    CFRelease(a->au);
    CFRelease(a->failed);
    a->au = a->failed = NULL;
    rig_ext_failed(a->src, "failed");
    return 0;
  }
  a->running = 1;
  return 1;
}

int rig_apple_au_stop(rig_apple_au *a) {
  if (!a->running) return 1;
  atomic_store_explicit(&a->stop, 1, memory_order_release);
  semaphore_signal(a->wake);
  const mach_timespec_t wait = {1, 0};
  if (semaphore_timedwait(a->ended, wait) != KERN_SUCCESS) return 0;
  a->running = 0;
  return 1;
}

void rig_apple_au_free(rig_apple_au *a) {
  semaphore_destroy(mach_task_self(), a->wake);
  semaphore_destroy(mach_task_self(), a->ended);
  free(a);
}

void rig_apple_au_times(rig_apple_au *a, double *avg_us, double *max_us) {
  const uint64_t n = atomic_exchange(&a->blocks, 0), t = atomic_exchange(&a->ticks, 0), w = atomic_exchange(&a->worst, 0);
  *avg_us = n ? (double)rig_apple_host_to_ns(t) / 1000.0 / (double)n : 0;
  *max_us = (double)rig_apple_host_to_ns(w) / 1000.0;
}
#endif
