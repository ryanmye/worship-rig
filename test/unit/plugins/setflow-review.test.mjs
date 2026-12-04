// Lane PL8: regression tests for the skeptic review (native/docs/reviews/pl8-skeptic.md, S1-S11 and the nits). The
// R-tests are the reviewer's repros, ported; each failed on eb2b72e4 and passes with its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, song, until, sleep, RIG_SONGS } from './lib/setflow/world.mjs';
import * as music from '../../../plugins/setflow/lib/music.js';

const { parseKey, normTitle } = music;

const SET = () => [song('sf-way', 'Way Maker', 'F'), song('sf-good', 'Goodness of God', 'Bb')];
const hello = (w) => until(() => w.sf.received.some((m) => m.type === 'hello'), 1000, 'hello');
/** Make Rig answer the first `name` act with an error `code` (the rest go through). */
const failOnce = (w, name, code) => {
  const orig = w.rig.methods['rig.act'];
  const seen = { n: 0, at: 0 };
  w.host.methods['rig.act'] = (a) => {
    if (a.name === name && seen.n === 0) {
      seen.n++;
      seen.at = Date.now();
      throw Object.assign(new Error(`fake ${code}`), { code });
    }
    return orig(a);
  };
  return seen;
};

test('S1 (R1): a SetFlow song Rig lacks moves nothing in the song Rig plays, and says why', async () => {
  const w = await world({ songs: [song('sf-x', 'Build My Life', 'G')], rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => /no Rig song/.test(w.lastStatus().text), 1000, 'no match');
  w.sf.md('NEXT');
  await sleep(150);
  assert.deepEqual(w.rig.acts.map((a) => a.name), [], 'no transpose, no snapshot on Other Song');
  assert.equal(w.rig.heardKey('r-other'), 'D');
  assert.match(w.lastStatus().text, /"Build My Life": no Rig song/);
});

test('S1 (R1b): a title two Rig songs share moves nothing either', async () => {
  const twins = [...RIG_SONGS, { id: 'r-way2', name: 'Way  maker', pc: 4 }];
  const w = await world({ songs: SET(), rigSongs: twins, current: 'r-other' });
  await until(() => /2 Rig songs/.test(w.lastStatus().text), 1000, 'ambiguous');
  w.sf.md('NEXT');
  await sleep(150);
  assert.equal(w.rig.names('transposeBy').length + w.rig.names('scenes.go').length, 0);
  // a link settles it: then the key and the section follow
  w.settings({ songLinks: { 'Way Maker': 'r-way2' } });
  await until(() => w.rig.st.current === 'r-way2' && w.rig.st.scene === 0, 1000, 'linked song, its section');
});

test('S2 (R2): a vamp that ends while swell(true) waits for its retry leaves no swell on', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  failOnce(w, 'swell', 'rate-limited');
  w.sf.md('VAMP');
  await sleep(40);
  w.sf.md('NEXT'); // the band moves on within the retry wait
  await sleep(600);
  assert.equal(w.rig.st.swell, false, 'no swell after the vamp ended');
});

test('S2: a vamp that ends while swell(true) is in flight lets the swell go when it lands', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  const orig = w.rig.methods['rig.act'];
  w.host.methods['rig.act'] = async (a) => {
    if (a.name === 'swell' && a.args[0] === true) await sleep(120); // a slow answer
    return orig(a);
  };
  w.sf.md('VAMP');
  await sleep(30);
  w.sf.md('NEXT');
  await until(() => w.rig.names('swell').length === 2, 1000, 'on, then off');
  assert.deepEqual(w.rig.names('swell').map((a) => a.args[0]), [true, false]);
  assert.equal(w.rig.st.swell, false);
});

test('S2: a status with no state lets a swell go', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await hello(w);
  w.sf.md('NEXT');
  w.sf.md('VAMP');
  await until(() => w.rig.st.swell === true, 1000, 'swell on');
  w.sf.raw(JSON.stringify({ type: 'status', status: { state: null, controllerId: null, title: null } }));
  await until(() => w.rig.st.swell === false, 1000, 'swell let go');
});

test('S3 (R3): END then NEXT while the fade waits for its retry: no fade on the next song', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  failOnce(w, 'fadeOutAll', 'rate-limited');
  w.sf.md('END');
  await sleep(40);
  w.sf.md('NEXT'); // SetFlow loads Goodness of God
  await until(() => w.rig.st.current === 'r-good', 1000, 'next song');
  await sleep(600);
  assert.equal(w.rig.names('fadeOutAll').length, 0, 'the old song\'s fade never landed on the new one');
});

test('S3: a fade that timed out is not sent again', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  const seen = failOnce(w, 'fadeOutAll', 'timeout');
  w.sf.md('END');
  await until(() => seen.n === 1, 1000, 'the fade, answered timeout');
  await sleep(600);
  assert.equal(w.rig.names('fadeOutAll').length, 0, 'no second fade');
});

test('S4 (R4): a status without a state, then the same session, does not undo the keys player', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => w.rig.st.current === 'r-way' && w.rig.st.cued === 'r-good', 1000, 'settled');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  w.rig.byHand.selectSong('r-other'); // the keys player picks another song by hand
  await sleep(40);
  w.sf.raw(JSON.stringify({ type: 'status', status: { recovery: null } })); // a status the reader can't use
  w.sf.broadcast(); // then the same session again
  await sleep(150);
  assert.equal(w.rig.st.current, 'r-other', 'the keys player\'s song stays');
  assert.equal(w.rig.names('selectSong').length, 1);
});

test('S5 (R5): control turned off while a press waits: nothing is sent and control is not taken', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'conductor' } });
  await hello(w);
  const http = w.host.methods['net.http'];
  let release;
  const held = new Promise((r) => { release = r; });
  w.host.methods['net.http'] = async (a) => {
    if (a.method === 'POST') await held;
    return http(a);
  };
  const p1 = w.press('next');
  await sleep(20);
  const p2 = w.press('repeat'); // queued behind the first
  await sleep(20);
  w.settings({ control: 'off' });
  await sleep(20);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  await sleep(100);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.match(r2.error.message, /off/);
  assert.equal(w.sf.received.filter((m) => m.type === 'command').length, 0, 'no command after Off');
  // the first press's POST was already on its way when control went off: only that one reaches SetFlow (Off doesn't
  // hand control back: SetFlow's protocol has no release, see the lane file)
  assert.equal(w.sf.urls.filter((u) => u.includes('/api/session/control')).length, 1, 'the waiting press took nothing');
});

test('S6 (R6): the MD skips 4 songs: the 5th song\'s first section does not wait for the old fetches', async () => {
  const titles = ['Way Maker', 'Goodness of God', 'Other Song', 'Way Maker', 'Goodness of God'];
  const w = await world({ songs: titles.map((t, i) => song(`sf-${i}`, t, 'E')), rigSongs: RIG_SONGS,
    current: 'r-way' });
  await hello(w);
  await sleep(1300); // the first song's fetch done
  for (let i = 0; i < 4; i++) {
    w.sf.md('END');
    w.sf.md('NEXT');
    await sleep(30);
  }
  const t0 = Date.now();
  w.sf.md('NEXT'); // the first verse of the 5th song
  await until(() => w.rig.acts.some((a) => a.name === 'scenes.go' && a.wall >= t0), 8000, 'verse snapshot');
  const ms = Date.now() - t0;
  assert.ok(ms < 1500, `the verse waited ${ms} ms for stale fetches`);
  const gets = w.sf.urls.filter((u) => u.startsWith('GET'));
  assert.ok(gets.length <= 3, `at most the first, one in the skip and the current: ${JSON.stringify(gets)}`);
});

test('S7 (R7): a refused scenes.go does not hold back the next, newer section change', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.st.cued === 'r-good', 1000, 'settled');
  await sleep(1300);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  await sleep(50);
  failOnce(w, 'scenes.go', 'rate-limited');
  w.sf.md('NEXT'); // chorus: refused
  await sleep(200);
  const t2 = Date.now();
  w.sf.md('JUMP', { sectionId: 'sf-way-b' }); // the bridge, 200 ms later: a new change
  await until(() => w.rig.acts.some((a) => a.name === 'scenes.go' && a.wall >= t2), 1000, 'bridge');
  const lat = w.rig.acts.find((a) => a.name === 'scenes.go' && a.wall >= t2).wall - t2;
  assert.ok(lat < 50, `the newer change waited ${lat} ms for the old one's retry`);
});

test('S7: a refused scenes.go with nothing newer is retried after about 260 ms', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.st.cued === 'r-good', 1000, 'settled');
  await sleep(1300);
  const seen = failOnce(w, 'scenes.go', 'rate-limited');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse after the retry');
  const took = w.rig.names('scenes.go')[0].wall - seen.at;
  assert.ok(took >= 250 && took < 300, `retried after ${took} ms`);
});

test('S8: transposeBy or selectSong that timed out is not sent again; the status says so', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  const sel = failOnce(w, 'selectSong', 'timeout');
  await until(() => sel.n === 1, 1000, 'selectSong answered timeout');
  await sleep(500);
  assert.equal(w.rig.names('selectSong').length, 0, 'no second selectSong');
  assert.equal(w.rig.st.current, 'r-other');
  assert.match(w.lastStatus().text, /no answer/);
  const w2 = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  const tr = failOnce(w2, 'transposeBy', 'timeout');
  await until(() => tr.n === 1, 1000, 'transposeBy answered timeout');
  await sleep(500);
  assert.equal(w2.rig.names('transposeBy').length, 0, 'no second transpose');
  assert.match(w2.lastStatus().text, /no answer/);
});

test('S9: taking control from the MD shows a toast (ui.notify) and the label says who has it', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'conductor' } });
  await hello(w);
  await until(() => /^FULL CONTROL \(the MD has it\) · /.test(w.lastStatus().text), 1000, 'the MD has it');
  assert.equal((await w.press('next')).ok, true);
  const notes = w.host.sent.filter((m) => m.t === 'call' && m.method === 'ui.notify');
  assert.equal(notes.length, 1);
  assert.match(notes[0].args.text, /took control of SetFlow/);
  await until(() => /^FULL CONTROL of SetFlow · /.test(w.lastStatus().text), 1000, 'Rig has it');
  assert.equal((await w.press('next')).ok, true);
  assert.equal(w.host.sent.filter((m) => m.t === 'call' && m.method === 'ui.notify').length, 1,
    'no toast when Rig already had control');
});

test('S10: keys compare by mode: a minor key is read as its relative major on both sides', () => {
  const d = (a, b) => music.keyStep(parseKey(a), parseKey(b));
  assert.equal(d('G', 'Em'), 0, 'Em is G\'s relative minor: no transpose');
  assert.equal(d('Em', 'G'), 0);
  assert.equal(d('Em', 'F#m'), 2, 'like with like');
  assert.equal(d('G', 'Am'), 5, 'Am → its relative major C');
  assert.equal(d('E', 'F'), 1);
});

test('S10: SetFlow\'s Em against Rig\'s G sends no transpose', async () => {
  const w = await world({ songs: [song('sf-good', 'Goodness of God', 'F#m')], rigSongs: RIG_SONGS,
    current: 'r-other' });
  await until(() => w.rig.st.current === 'r-good', 1000, 'song');
  await sleep(200);
  assert.equal(w.rig.names('transposeBy').length, 0, 'A and F#m are the same key signature');
});

test('N5: a close for a socket that isn\'t the current one doesn\'t hide the next vamp', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  w.host.send({ t: 'event', name: 'net.ws.closed', data: { sock: 'not-ours', code: 1000, reason: '' } });
  await sleep(20);
  w.sf.md('VAMP');
  await until(() => w.rig.st.swell === true, 1000, 'the vamp swells');
});

test('N8 (not a bug: NFKD splits U+0130 before the marks go): a dotted capital I matches i', () => {
  assert.equal(normTitle('İsa Mesih'), normTitle('isa mesih'));
});

test('N9: a song-topic event that still shows the old key does not end the wait for the new one', async () => {
  const { Follower } = await import('../../../plugins/setflow/lib/follower.js');
  const sent = [];
  const f = new Follower({ act: async (name, args) => {
    sent.push([name, ...args]);
    return true;
  }, log: () => {}, changed: () => {} }, {});
  f.onRig('song', { id: 'r', key: 'C' });
  f.onRig('snapshot', { songId: 'r', n: null, count: 3 });
  f.onRig('library.index', { songs: [{ id: 'r', name: 'X', key: 'C' }] });
  f.onStatus({ title: 'X', service: null, session: { id: 's1', revision: 1, songId: 'x', status: 'active',
    key: 'D', vamping: false, occurrenceId: null, sectionId: null, sequence: [] } });
  await sleep(5);
  assert.deepEqual(sent, [['transposeBy', 2]]);
  f.onRig('song', { id: 'r', key: 'C', cued: null }); // another change (a cue), the key not shown yet
  f.onStatus({ title: 'X', service: null, session: { id: 's1', revision: 2, songId: 'x', status: 'active',
    key: 'E', vamping: false, occurrenceId: null, sectionId: null, sequence: [] } });
  await sleep(5);
  assert.deepEqual(sent, [['transposeBy', 2]], 'waits: the topic still shows C');
  f.onRig('song', { id: 'r', key: 'D' }); // now it shows the transpose
  await sleep(5);
  assert.deepEqual(sent, [['transposeBy', 2], ['transposeBy', 2]], 'D → E');
});

test('N10: clearing the host closes the socket and says so', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await hello(w);
  w.settings({ host: '' });
  await until(() => w.lastStatus().state === 'bad-config', 1000, 'bad-config');
  await until(() => w.host.sent.some((m) => m.t === 'call' && m.method === 'net.ws.close'), 1000, 'closed');
});

test('N7: sections that can\'t be read show on the status line', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  w.sf.methods.httpHook = (path, r) => (path.startsWith('/api/session/content') || path.startsWith('/api/songs/')
    ? { status: 503, body: { error: 'fake: down' } } : r);
  await until(() => /no sections, so no snapshots/.test(w.lastStatus().text), 9000, 'the status says so');
  assert.equal(w.lastStatus().state, 'warning');
});

test('N13: a status without a session drops what still waited for the old one', async () => {
  const { Follower } = await import('../../../plugins/setflow/lib/follower.js');
  const sent = [];
  let land;
  const f = new Follower({ act: (name, args) => {
    sent.push([name, ...args]);
    return name === 'selectSong' ? new Promise((r) => { land = r; }) : Promise.resolve(true);
  }, log: () => {}, changed: () => {} }, {});
  f.onRig('song', { id: 'r0', key: 'C' });
  f.onRig('snapshot', { songId: 'r0', n: null, count: 3 });
  f.onRig('library.index', { songs: [{ id: 'r0', name: 'Zero', key: 'C' }, { id: 'r1', name: 'X', key: 'C' }] });
  f.onStatus({ title: 'X', service: null, session: { id: 's1', revision: 1, songId: 'x', status: 'active',
    key: 'D', vamping: false, occurrenceId: null, sectionId: null, sequence: [] } });
  await sleep(5);
  assert.deepEqual(sent, [['selectSong', 'r1']], 'the key waits for the switch');
  f.onStatus({ title: null, service: null, session: null }); // SetFlow stops
  land(true);
  f.onRig('song', { id: 'r1', key: 'C' });
  await sleep(5);
  assert.deepEqual(sent, [['selectSong', 'r1']], 'no transpose for a song SetFlow no longer plays');
});

test('S3: END, then PREVIOUS while the fade waits for its retry: the song plays on, no fade', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  failOnce(w, 'fadeOutAll', 'rate-limited');
  w.sf.md('END');
  await sleep(40);
  w.sf.md('PREVIOUS'); // the MD pressed END by mistake: the same session plays again
  await sleep(500);
  assert.equal(w.rig.names('fadeOutAll').length, 0);
});

test('S5: a clicker press still waiting when control goes off sends no input', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'clicker' } });
  await until(() => w.sf.inputs.pending.length === 1, 1000, 'asked to be an input');
  w.sf.approve(w.sf.hello());
  await until(() => /^Clicker · /.test(w.lastStatus().text), 1000, 'approved');
  const send = w.host.methods['net.ws.send'];
  let release;
  const held = new Promise((r) => { release = r; });
  w.host.methods['net.ws.send'] = async (a) => {
    if (JSON.parse(a.text).type === 'input') await held;
    return send(a);
  };
  const p1 = w.press('next');
  await sleep(20);
  const p2 = w.press('next'); // waits behind the first
  await sleep(20);
  w.settings({ control: 'off' });
  await sleep(20);
  release();
  const [, r2] = await Promise.all([p1, p2]);
  assert.equal(r2.ok, false);
  assert.match(r2.error.message, /off/);
  assert.equal(w.sf.received.filter((m) => m.type === 'input').length, 1, 'only the press already sent');
});
