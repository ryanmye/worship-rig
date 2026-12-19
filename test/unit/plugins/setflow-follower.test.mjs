// Lane PL8: the SetFlow plugin's follower end to end against the SDK's fake host (every message the plugin sends is
// checked against the 1.0 messages schema and Rig's 100-a-second bucket), a fake Rig and a fake SetFlow written from
// SetFlow's protocol (no SetFlow code). D39's order: song (title or link), key, section → snapshot, vamp, end, the
// setlist's next song; unknown fields; SetFlow dropping and coming back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, song, until, sleep, RIG_SONGS } from './lib/setflow/world.mjs';

const SET = () => [song('sf-way', 'Way Maker', 'F'), song('sf-good', 'Goodness of God', 'Bb')];
const names = (w) => w.rig.acts.map((a) => a.name);
const clean = (w) => {
  assert.deepEqual(w.host.invalid, [], 'every message valid');
  assert.deepEqual(w.host.overRate, [], 'never over Rig\'s message bucket');
};

test('follows the song by title, its key, and cues the setlist\'s next song', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => w.rig.st.current === 'r-way' && w.rig.heardKey('r-way') === 'F' && w.rig.st.cued === 'r-good',
    2000, 'song, key and cue');
  assert.deepEqual(w.rig.names('selectSong').map((a) => a.args), [['r-way']]);
  assert.deepEqual(w.rig.names('transposeBy').map((a) => a.args), [[1]], 'E → F is +1');
  assert.deepEqual(w.rig.names('cueSong').map((a) => a.args), [['r-good']]);
  // the transpose came after Rig showed the new song (not on the old one)
  assert.ok(names(w).indexOf('transposeBy') > names(w).indexOf('selectSong'));
  assert.equal(w.rig.heardKey('r-other'), 'D', 'the old song was not transposed');
  await until(() => /Way Maker/.test(w.lastStatus().text), 500, 'status');
  assert.equal(w.lastStatus().state, 'ok');
  clean(w);
});

test('section type → snapshot through sectionMap; an unmapped section changes nothing', async () => {
  const extra = [{ id: 'sf-way-i', type: 'intro', label: 'Intro' }, { id: 'sf-way-t', type: 'custom',
    label: 'Big Tag 2' }];
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'E', extra)], rigSongs: RIG_SONGS, current: 'r-way',
    settings: { sectionMap: { Verse: 1, 'pre chorus': 2, chorus: '2', bridge: 3, 'big tag': 1 } } });
  await until(() => w.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  const want = [];
  for (const [type, n] of [['verse', 0], ['chorus', 1], ['verse', 0], ['chorus', 1], ['bridge', 2], ['chorus', 1]]) {
    w.sf.md('NEXT');
    want.push(n);
    await until(() => w.rig.st.scene === n, 1000, `${type} → snapshot ${n + 1}`);
  }
  w.sf.md('NEXT'); // intro: not in the map
  await sleep(40);
  assert.equal(w.rig.st.scene, 1, 'the intro left Rig where it was');
  w.sf.md('NEXT'); // "Big Tag 2", a custom section: its name without the number matches
  await until(() => w.rig.st.scene === 0, 1000, 'custom section by its name');
  assert.deepEqual(w.rig.names('scenes.go').map((a) => a.args[0]), [...want, 0]);
  assert.equal(w.rig.names('selectSong').length, 0, 'already on the song: no switch');
  assert.equal(w.rig.names('transposeBy').length, 0, 'already in E: no transpose');
  clean(w);
});

test('a section that arrives while Rig still loads the song waits for it (scenes.go would answer false)', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other', loadMs: 120 });
  await until(() => w.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  w.sf.md('NEXT');
  w.sf.md('NEXT'); // chorus, before the song has loaded
  await until(() => w.rig.st.scene === 1, 1500, 'chorus snapshot after the load');
  assert.ok(w.rig.names('scenes.go').every((a) => a.value === true), 'no refused scenes.go');
  clean(w);
});

test('vamp: hold sends nothing; swell starts on the vamp and ends when the band moves on', async () => {
  const hold = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => hold.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  hold.sf.md('NEXT');
  hold.sf.md('VAMP');
  await sleep(60);
  assert.equal(hold.rig.names('swell').length, 0);

  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await until(() => w.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  w.sf.md('VAMP');
  await until(() => w.rig.st.swell === true, 1000, 'swell on');
  w.sf.md('NEXT');
  await until(() => w.rig.st.swell === false && w.rig.st.scene === 1, 1000, 'swell off, chorus');
  assert.deepEqual(w.rig.names('swell').map((a) => a.args), [[true], [false]]);
  clean(w);
});

test('the end fades out (endFade seconds), never PANIC; a swell is let go too', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way',
    settings: { endFade: 4.5, vamp: 'swell' } });
  await until(() => w.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  w.sf.md('NEXT');
  w.sf.md('VAMP');
  await until(() => w.rig.st.swell === true, 1000, 'swell');
  w.sf.md('END');
  await until(() => w.rig.names('fadeOutAll').length === 1 && w.rig.st.swell === false, 1000, 'fade');
  assert.deepEqual(w.rig.names('fadeOutAll')[0].args, [4.5]);
  assert.equal(w.rig.names('panic').length, 0);
  assert.ok(!w.plugin.grants.actions.includes('panic'), 'the plugin is not even granted PANIC');
  // endFade Off (null): the end sends nothing
  const off = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { endFade: null } });
  await until(() => off.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  off.sf.md('NEXT');
  off.sf.md('END');
  await sleep(60);
  assert.equal(off.rig.names('fadeOutAll').length, 0);
  clean(w);
});

test('the setlist moves on: the next song is selected, transposed and the one after it cued', async () => {
  const songs = [...SET(), song('sf-other', 'Other Song', 'Eb')];
  const w = await world({ songs, rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.st.cued === 'r-good', 1000, 'first cue');
  w.sf.md('END');
  w.sf.md('NEXT'); // SetFlow loads the setlist's next song at Ready
  await until(() => w.rig.st.current === 'r-good' && w.rig.heardKey('r-good') === 'Bb'
    && w.rig.st.cued === 'r-other', 2000, 'second song');
  assert.deepEqual(w.rig.names('transposeBy').map((a) => a.args), [[1], [1]], 'E→F, then A→Bb');
  assert.equal(w.rig.names('fadeOutAll').length, 0, 'END at Ready: nothing was playing, no fade');
  clean(w);
});

test('a mid-song key change from the MD transposes again, by the shorter way', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.heardKey('r-way') === 'F', 1000, 'F');
  w.sf.setKey('D');
  await until(() => w.rig.heardKey('r-way') === 'D', 1000, 'D');
  w.sf.setKey('Ab');
  await until(() => w.rig.heardKey('r-way') === 'Ab', 1000, 'Ab');
  assert.deepEqual(w.rig.names('transposeBy').map((a) => a.args[0]), [1, -3, 6]);
  clean(w);
});

test('never fights the keys player: a song or snapshot picked by hand stays until SetFlow changes', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.st.cued === 'r-good', 1000, 'settled');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  w.rig.byHand['scenes.go'](2); // the keys player picks snapshot 3
  w.sf.setKey('F'); // an unrelated SetFlow change: the same key, a new revision
  await sleep(60);
  assert.equal(w.rig.st.scene, 2, 'the hand-picked snapshot stays');
  w.rig.byHand.selectSong('r-other'); // and another song
  await sleep(30);
  w.sf.md('NEXT'); // SetFlow's chorus: its snapshot is for Way Maker, which no longer plays
  await sleep(60);
  assert.equal(w.rig.st.current, 'r-other', 'no switch back');
  assert.equal(w.rig.names('selectSong').length, 0);
  assert.deepEqual(w.rig.names('scenes.go').map((a) => a.args[0]), [0]);
  clean(w);
});

test('song links win over titles; two Rig songs with the title, or none, switch nothing and say why', async () => {
  const twins = [...RIG_SONGS, { id: 'r-way2', name: 'Way  maker', pc: 4 }];
  const amb = await world({ songs: SET(), rigSongs: twins, current: 'r-other' });
  await until(() => /2 Rig songs/.test(amb.lastStatus().text), 1000, 'ambiguous status');
  assert.equal(amb.lastStatus().state, 'warning');
  assert.equal(amb.rig.names('selectSong').length, 0);

  const linked = await world({ songs: SET(), rigSongs: twins, current: 'r-other',
    settings: { songLinks: { 'WAY MAKER': 'r-way2' } } });
  await until(() => linked.rig.st.current === 'r-way2', 1000, 'linked by id');

  const byName = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way',
    settings: { songLinks: { 'Way Maker': 'Other Song' } } });
  await until(() => byName.rig.st.current === 'r-other', 1000, 'linked by name');

  const none = await world({ songs: [song('sf-x', 'Build My Life (Live)', 'G')], rigSongs: RIG_SONGS,
    current: 'r-other' });
  await until(() => /no Rig song/.test(none.lastStatus().text), 1000, 'no match status');
  // a song added to Rig afterwards is matched (loose title: no "(Live)")
  none.rig.lib.set('r-bml', { id: 'r-bml', name: 'Build my Life', pc: 7, heard: 7, scenes: 3 });
  none.rig.byHand.emit('library.index');
  await until(() => none.rig.st.current === 'r-bml', 1000, 'matched after the library changed');
  clean(none);
});

test('unknown fields, unknown message types and garbage are ignored', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other', extra: true });
  await until(() => w.rig.st.current === 'r-way', 1000, 'follows with extra fields');
  w.sf.raw('not json');
  w.sf.raw('[1,2]');
  w.sf.raw(JSON.stringify({ type: 'hologram', status: 42 }));
  w.sf.raw(JSON.stringify({ type: 'status', status: { state: { sessionId: 5 } } }));
  w.sf.raw(JSON.stringify({ type: 'status', status: 'nope' }));
  w.sf.broadcast();
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'still following after garbage');
  assert.equal(w.link.stats.bad, 2);
  clean(w);
});

test('SetFlow drops: Rig keeps playing (nothing sent), the plugin retries with backoff and catches up', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.st.cued === 'r-good', 1000, 'settled');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  const before = w.rig.acts.length;
  w.sf.drop(true); // and stays down for a while
  await until(() => w.lastStatus().state === 'retrying', 500, 'retrying');
  assert.match(w.lastStatus().text, /still playing/);
  await until(() => w.sf.urls.filter((u) => u.startsWith('ws:')).length >= 3, 1000, 'two failed retries');
  assert.equal(w.rig.acts.length, before, 'nothing sent to Rig while SetFlow is away');
  w.sf.md('NEXT'); // the band moved on meanwhile
  w.sf.up();
  await until(() => w.rig.st.scene === 1, 1000, 'caught up after reconnecting');
  assert.equal(w.lastStatus().state, 'ok');
  assert.equal(w.rig.names('fadeOutAll').length + w.rig.names('panic').length, 0);
  const hellos = w.sf.received.filter((m) => m.type === 'hello');
  assert.equal(hellos.length, 2);
  assert.equal(hellos[0].clientId, hellos[1].clientId, 'the same client id each time');
  assert.equal(hellos[0].role, 'musician');
  // the same session after a reconnect is not a new song: nothing is selected again
  assert.equal(w.rig.names('selectSong').length, 0);
  clean(w);
});

test('a reconnect into a vamp or an ended song starts no swell and no fade', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await until(() => w.rig.st.cued === 'r-good', 1000, 'settled');
  w.sf.drop(true);
  w.sf.md('NEXT');
  w.sf.md('VAMP');
  w.sf.up();
  await until(() => w.rig.st.scene === 0, 1000, 'reconnected');
  w.sf.drop(true);
  w.sf.md('END');
  w.sf.up();
  await until(() => /ended/.test(w.lastStatus().text), 1000, 'sees the end');
  assert.equal(w.rig.names('swell').length + w.rig.names('fadeOutAll').length, 0);
  clean(w);
});

test('the sections: content for another session is not used; a too-large content falls back to the song', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.follower.sf.sections.size === 3, 1000, 'sections');
  assert.ok(w.sf.urls.includes('GET http://setflow.local:5280/api/session/content'));

  const big = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => big.follower.sf.sections.size === 3, 1000, 'sections');
  big.sf.methods.httpHook = (path) => {
    if (path === '/api/session/content') {
      const e = new Error('body over 64 KiB');
      e.code = 'too-large';
      throw e;
    }
    return null;
  };
  big.sf.md('END');
  big.sf.md('NEXT'); // the next song: its content is "too large"
  await until(() => big.follower.sf.sectionsFor === big.sf.sf.session.sessionId, 4000, 'fallback sections');
  assert.ok(big.sf.urls.includes('GET http://setflow.local:5280/api/songs/sf-good'));
  big.sf.md('NEXT');
  await until(() => big.rig.st.scene === 0, 1000, 'snapshot from the fallback');
});

test('a fast MD: 30 section changes in a burst end on the last section, within Rig\'s rig.act rate', async () => {
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'E')], rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.follower.sf.sections.size === 3, 1000, 'sections');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  for (let i = 0; i < 30; i++) w.sf.md(i % 2 ? 'PREVIOUS' : 'NEXT');
  // 15 NEXT / 15 PREVIOUS: back on the first verse... then one more NEXT: the chorus
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 1, 2000, 'the last section wins');
  await sleep(100);
  const goes = w.rig.names('scenes.go');
  assert.equal(goes[goes.length - 1].args[0], 1);
  // never more than 10 in any second (api.md §12)
  for (const a of goes) assert.ok(goes.filter((b) => b.at >= a.at && b.at < a.at + 1000).length <= 10);
  clean(w);
});

test('settings: a new host reconnects there; followSong / followKey / cueNext off', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other',
    settings: { followSong: false, followKey: false, cueNext: false } });
  await until(() => w.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'sections still follow on the song Rig plays');
  assert.deepEqual(names(w), ['scenes.go']);
  w.settings({ host: '192.168.1.40' });
  await until(() => w.sf.urls.includes('ws://192.168.1.40:5280/ws'), 1000, 'reconnect to the new host');
  clean(w);
});

test('no host set: bad-config, and no connection is tried', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other', settings: { host: '' } });
  await until(() => w.lastStatus() && w.lastStatus().state === 'bad-config', 500, 'bad-config');
  assert.equal(w.sf.urls.length, 0);
});

test('the end lets a swell go when the swell\'s turn comes after the fade\'s answer (interop)', async () => {
  const { Follower } = await import('../../../plugins/setflow/lib/follower.js');
  const sent = [];
  const f = new Follower({ act: async (name, args) => {
    sent.push([name, ...args]);
    return name === 'swell' ? args[0] : null;
  }, log: () => {}, changed: () => {} }, { vamp: 'swell', endFade: 6 });
  f.onRig('song', { id: 'r', key: 'C' });
  f.onRig('snapshot', { songId: 'r', n: null, count: 3 });
  const st = (status, vamping) => ({ title: 'X', service: null, session: { id: 's1', revision: 1, songId: 'x',
    status, key: 'C', vamping, occurrenceId: 'o1', sectionId: 'a', sequence: [] } });
  f.onStatus(st('active', false));
  f.onStatus(st('active', true));
  await sleep(5);
  assert.equal(f.swellOn, true);
  f.lanes.swell.inflight = true; // the swell lane is busy (in the app: waiting for its rate token) …
  f.onStatus(st('ended', false));
  await sleep(5); // … while the fade goes and is answered
  assert.deepEqual(sent.map((x) => x[0]), ['swell', 'fadeOutAll']);
  f.lanes.swell.inflight = false;
  f.pump();
  await sleep(5);
  assert.deepEqual(sent.pop(), ['swell', false], 'the swell is let go');
});

test('Rig\'s state comes after the act\'s answer (the app): the key and the section still follow a song switch',
  async () => {
    // found by the plugins-setflow self-test row: in the app, state.song still named the old song when selectSong
    // answered, so the key lane took it for "the keys player moved on" and dropped the transpose
    const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other', topicMs: 60 });
    await until(() => w.rig.st.current === 'r-way' && w.rig.st.cued === 'r-good', 2000, 'song and cue');
    await until(() => w.rig.heardKey('r-way') === 'F', 2000, 'the key, after Rig shows the new song');
    assert.deepEqual(w.rig.names('transposeBy').map((a) => a.args), [[1]]);
    assert.equal(w.rig.heardKey('r-other'), 'D', 'the old song was not transposed');
    w.sf.md('NEXT'); // verse, right after the switch
    await until(() => w.rig.st.scene === 0, 2000, 'the verse snapshot');
    assert.ok(w.rig.names('scenes.go').every((a) => a.value === true), 'no refused scenes.go');
    clean(w);
  });

test('a retry is not held back by a longer wait already set (a 260 ms retry during a 2 s switch settle)', async () => {
  const { Follower } = await import('../../../plugins/setflow/lib/follower.js');
  const { RigError } = await import('../../../plugins/setflow/rig-plugin.js');
  const sent = [];
  // not following songs: the sections apply to what Rig plays (a SetFlow song with no Rig song moves nothing)
  const f = new Follower({ act: async (name, args) => {
    sent.push([Date.now(), name, ...args]);
    if (sent.length === 1) throw new RigError('rate-limited', 'slow down');
    return true;
  }, log: () => {}, changed: () => {} }, { sectionMap: { verse: 1 }, followSong: false });
  f.onRig('song', { id: 'r', key: 'C' });
  f.onRig('snapshot', { songId: 'r', n: null, count: 3 });
  f.wake(2000); // e.g. a switch settle
  f.sf.sectionsFor = 's1';
  f.sf.sections = new Map([['a', { type: 'verse', label: 'Verse 1' }]]);
  f.onStatus({ title: 'X', service: null, session: { id: 's1', revision: 1, songId: 'x', status: 'active',
    key: 'C', vamping: false, occurrenceId: 'o1', sectionId: 'a', sequence: [] } });
  await until(() => sent.length === 2, 1200, 'the retry, 260 ms after the refusal');
  assert.ok(sent[1][0] - sent[0][0] < 1000, `retried after ${sent[1][0] - sent[0][0]} ms`);
});

test('a late snapshot topic is not taken for what plays: V C V C sends the second verse too', async () => {
  // found by the plugins-setflow self-test row: Rig's snapshot topic still said verse (from the first one) when the
  // second verse came, so the plan called it "already playing" while Rig played the chorus
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'E')], rigSongs: RIG_SONGS, current: 'r-way',
    topicMs: 300 });
  await until(() => w.sf.received.some((m) => m.type === 'hello') && w.follower.sf.sections.size === 3, 2000,
    'connected, sections read');
  await sleep(450); // the first values are in
  for (const n of [0, 1, 0, 1]) { // the fake plan: V C V C B C
    w.sf.md('NEXT');
    await until(() => w.rig.st.scene === n, 1000, `snapshot ${n + 1}`);
    await sleep(200); // the second verse comes when the first verse's topic has arrived, the chorus's not yet
  }
  assert.deepEqual(w.rig.names('scenes.go').map((a) => a.args[0]), [0, 1, 0, 1]);
  clean(w);
});
