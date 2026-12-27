// PAUSEKEY (Rig 2.14.3, D116): see rig_apple_now_playing.h. The headers give the compiler MediaPlayer's types; its classes and
// strings are looked up after dlopen, so nothing here makes the linker add the framework to the app
// (test/unit/native-shell/now-playing-load.test.mjs).
#import "rig_apple_now_playing.h"
#if TARGET_OS_OSX
#if !__has_feature(objc_arc)
#error "needs ARC"
#endif
#import <MediaPlayer/MediaPlayer.h>
#include <dlfcn.h>

static const char *const kPath = "/System/Library/Frameworks/MediaPlayer.framework/MediaPlayer";
static void *gLib;

static NSString *word(const char *name) {
    NSString *const __unsafe_unretained *p = (NSString *const __unsafe_unretained *)dlsym(gLib, name);
    return p ? *p : nil;
}

@implementation RigNowPlayingCenter {
    NSMutableArray<MPRemoteCommand *> *_commands;
    NSMutableArray *_targets;
    NSImage *_picture;
    MPMediaItemArtwork *_artwork;
}

+ (BOOL)loaded { return gLib != NULL; }

+ (instancetype)load_ {
    static RigNowPlayingCenter *one;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        gLib = dlopen(kPath, RTLD_LAZY | RTLD_LOCAL);
        if (gLib && NSClassFromString(@"MPRemoteCommandCenter") && NSClassFromString(@"MPNowPlayingInfoCenter")
            && NSClassFromString(@"MPMediaItemArtwork") && word("MPMediaItemPropertyTitle")
            && word("MPMediaItemPropertyArtist") && word("MPMediaItemPropertyArtwork")
            && word("MPNowPlayingInfoPropertyMediaType") && word("MPNowPlayingInfoPropertyIsLiveStream")
            && word("MPNowPlayingInfoPropertyPlaybackRate")) {
            one = [RigNowPlayingCenter new];
        } else {
            NSLog(@"rig: no Now Playing on this macOS");
        }
    });
    return one;
}

static MPNowPlayingInfoCenter *info(void) {
    return (MPNowPlayingInfoCenter *)[NSClassFromString(@"MPNowPlayingInfoCenter") performSelector:@selector(defaultCenter)];
}

- (void)joinWithPress:(BOOL (^)(RigNowPlayingKey))press {
    if (_commands) return;
    MPRemoteCommandCenter *c = [NSClassFromString(@"MPRemoteCommandCenter") sharedCommandCenter];
    for (MPRemoteCommand *x in @[
             c.stopCommand, c.nextTrackCommand, c.previousTrackCommand, c.skipForwardCommand, c.skipBackwardCommand,
             c.seekForwardCommand, c.seekBackwardCommand, c.changePlaybackPositionCommand, c.changePlaybackRateCommand,
             c.changeRepeatModeCommand, c.changeShuffleModeCommand, c.ratingCommand, c.likeCommand, c.dislikeCommand,
             c.bookmarkCommand, c.enableLanguageOptionCommand, c.disableLanguageOptionCommand
         ]) x.enabled = NO;
    _commands = [@[ c.playCommand, c.pauseCommand, c.togglePlayPauseCommand ] mutableCopy];
    _targets = [NSMutableArray array];
    [_commands enumerateObjectsUsingBlock:^(MPRemoteCommand *x, NSUInteger i, BOOL *stop) {
        x.enabled = YES;
        id t = [x addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
            __block BOOL did = NO;
            void (^act)(void) = ^{ did = press((RigNowPlayingKey)i); };
            if (NSThread.isMainThread) act();
            else dispatch_sync(dispatch_get_main_queue(), act);
            return did ? MPRemoteCommandHandlerStatusSuccess : MPRemoteCommandHandlerStatusNoActionableNowPlayingItem;
        }];
        [self->_targets addObject:t];
    }];
}

- (void)showTitle:(NSString *)title artist:(NSString *)artist picture:(NSImage *)picture playing:(BOOL)playing {
    if (picture != _picture) {
        _picture = picture;
        _artwork = nil;
        if (picture) {
            _artwork = [[NSClassFromString(@"MPMediaItemArtwork") alloc]
                initWithBoundsSize:picture.size
                    requestHandler:^NSImage *(CGSize size) { return picture; }];
        }
    }
    NSMutableDictionary *d = [@{
        word("MPMediaItemPropertyTitle") : title,
        word("MPNowPlayingInfoPropertyMediaType") : @(MPNowPlayingInfoMediaTypeAudio),
        word("MPNowPlayingInfoPropertyIsLiveStream") : @YES, // it has no length and no place to jump to
        word("MPNowPlayingInfoPropertyPlaybackRate") : @(playing ? 1.0 : 0.0),
    } mutableCopy];
    if (artist.length) d[word("MPMediaItemPropertyArtist")] = artist;
    if (_artwork) d[word("MPMediaItemPropertyArtwork")] = _artwork;
    info().nowPlayingInfo = d;
    info().playbackState = playing ? MPNowPlayingPlaybackStatePlaying : MPNowPlayingPlaybackStatePaused;
}

- (void)leave {
    [_commands enumerateObjectsUsingBlock:^(MPRemoteCommand *x, NSUInteger i, BOOL *stop) {
        [x removeTarget:self->_targets[i]];
        x.enabled = NO;
    }];
    _commands = nil;
    _targets = nil;
    _picture = nil;
    _artwork = nil;
    info().nowPlayingInfo = nil;
    info().playbackState = MPNowPlayingPlaybackStateStopped;
}

- (NSDictionary *)shown {
    NSDictionary *d = info().nowPlayingInfo;
    if (!d) return nil;
    return @{
        @"title" : d[word("MPMediaItemPropertyTitle")] ?: @"",
        @"artist" : d[word("MPMediaItemPropertyArtist")] ?: @"",
        @"picture" : @(d[word("MPMediaItemPropertyArtwork")] != nil),
        @"playing" : @(info().playbackState == MPNowPlayingPlaybackStatePlaying),
    };
}
@end
#endif
