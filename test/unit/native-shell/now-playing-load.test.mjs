// PAUSEKEY (Rig 2.14.3, D116): macOS's Now Playing (Sources/Audio/rig_apple_now_playing.m) costs nothing without a plugin that
// plays: the framework is no part of the app's own list, it isn't there before the first use and it is afterwards; a press
// comes through, the words and the picture arrive, and leaving takes all of it back. Runs on a Mac with clang.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../../..', import.meta.url).pathname;
const mac = process.platform === 'darwin';
let clang = false;
if (mac) try { execFileSync('xcrun', ['--find', 'clang'], { stdio: 'ignore' }); clang = true; } catch { /* none */ }

const MAIN = `
#import "rig_apple_now_playing.h"
#include <mach-o/dyld.h>
#include <stdio.h>
static int has(void) {
  for (uint32_t i = 0; i < _dyld_image_count(); i++) if (strstr(_dyld_get_image_name(i), "/MediaPlayer.framework/")) return 1;
  return 0;
}
int main(void) { @autoreleasepool {
  printf("before %d %d\\n", has(), RigNowPlayingCenter.loaded);
  RigNowPlayingCenter *c = [RigNowPlayingCenter load_];
  printf("after %d %d %d\\n", has(), RigNowPlayingCenter.loaded, c != nil && c == [RigNowPlayingCenter load_]);
  printf("empty %d\\n", c.shown == nil);
  [c joinWithPress:^BOOL(RigNowPlayingKey k) { return YES; }];
  NSImage *p = [[NSImage alloc] initWithSize:NSMakeSize(512, 512)];
  [c showTitle:@"Rain" artist:@"Ambient" picture:p playing:YES];
  NSDictionary *d = c.shown;
  printf("shown %s|%s|%d|%d\\n", [d[@"title"] UTF8String], [d[@"artist"] UTF8String], [d[@"picture"] intValue], [d[@"playing"] intValue]);
  [c showTitle:@"Rain" artist:@"" picture:nil playing:NO];
  d = c.shown;
  printf("shown %s|%s|%d|%d\\n", [d[@"title"] UTF8String], [d[@"artist"] UTF8String], [d[@"picture"] intValue], [d[@"playing"] intValue]);
  [c leave];
  printf("left %d\\n", c.shown == nil);
  [c leave];
} return 0; }
`;

test('Now Playing is loaded with the first plugin that plays, not before', { skip: !clang && 'needs a Mac with clang' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-now-playing.'));
  try {
    writeFileSync(join(dir, 'main.m'), MAIN);
    const src = join(root, 'native/apple/Sources/Audio');
    // as Xcode builds the app: modules, which add a header's framework to what is linked by themselves
    execFileSync('xcrun', ['clang', '-fobjc-arc', '-fmodules', '-Wall', '-Werror', '-mmacosx-version-min=14.5', '-I', src,
      join(src, 'rig_apple_now_playing.m'), join(dir, 'main.m'), '-framework', 'AppKit', '-o', join(dir, 'main')]);
    assert.doesNotMatch(execFileSync('otool', ['-L', join(dir, 'main')], { encoding: 'utf8' }), /MediaPlayer/);
    assert.deepEqual(execFileSync(join(dir, 'main'), { encoding: 'utf8' }).trim().split('\n'), [
      'before 0 0', 'after 1 1 1', 'empty 1', 'shown Rain|Ambient|1|1', 'shown Rain||0|0', 'left 1']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
