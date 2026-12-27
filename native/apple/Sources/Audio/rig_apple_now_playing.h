// PAUSEKEY (Rig 2.14.3, D116): macOS's Now Playing, for RigPluginNowPlaying.swift. MediaPlayer.framework is loaded when a
// plugin first plays, never at launch (rig_apple_now_playing.m), so it costs nothing without one. macOS only.
#ifndef RIG_APPLE_NOW_PLAYING_H
#define RIG_APPLE_NOW_PLAYING_H

#include <TargetConditionals.h>
#if TARGET_OS_OSX
#import <AppKit/AppKit.h>

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, RigNowPlayingKey) {
    RigNowPlayingKeyPlay,
    RigNowPlayingKeyPause,
    RigNowPlayingKeyToggle,
};

@interface RigNowPlayingCenter : NSObject
/// The one center (nil: this macOS has none). The first call loads the framework.
+ (nullable instancetype)load_;
/// The framework is here (the self-test asks; asking doesn't load it).
@property(class, readonly) BOOL loaded;
/// Take the play, pause and play/pause commands; everything else is off. `press`, on the main thread: whether there was
/// something to do it to.
- (void)joinWithPress:(BOOL (^)(RigNowPlayingKey key))press;
- (void)showTitle:(NSString *)title artist:(NSString *)artist picture:(nullable NSImage *)picture playing:(BOOL)playing;
/// Give the commands and the words back.
- (void)leave;
/// What macOS has now: title, artist, picture (a BOOL), playing (a BOOL), or nil for nothing (the self-test).
@property(nonatomic, readonly, nullable) NSDictionary<NSString *, id> *shown;
@end

NS_ASSUME_NONNULL_END
#endif
#endif
