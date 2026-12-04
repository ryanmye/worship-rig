// Lane PL8: regression tests for the skeptic review (native/docs/reviews/pl8-skeptic.md, S1-S11 and the nits). The
// R-tests are the reviewer's repros, ported; each failed on eb2b72e4 and passes with its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, song, until, sleep, RIG_SONGS } from './lib/setflow/world.mjs';
import { normTitle } from '../../../plugins/setflow/lib/music.js';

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
  await sleep(1200); // past the HTTP gap after the sections fetch: the POST goes at once (R2-3 tests the queued one)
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

// S10's relative-major rule was replaced in round 2 (R2-2): see the R2-2 tests below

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

test('N9 (round 2: key changes are SetFlow\'s steps): a change while Rig\'s topic still shows the old key is one step',
  async () => {
    // the first fix waited for the topic to show the transpose before reading Rig's key again; with steps (R2-2) the
    // topic isn't read after the first key, so a stale one can't double a step
    const { Follower } = await import('../../../plugins/setflow/lib/follower.js');
    const sent = [];
    const f = new Follower({ act: async (name, args) => {
      sent.push([name, ...args]);
      return true;
    }, log: () => {}, changed: () => {} }, {});
    f.onRig('song', { id: 'r', key: 'C' });
    f.onRig('snapshot', { songId: 'r', n: null, count: 3 });
    f.onRig('library.index', { songs: [{ id: 'r', name: 'X', key: 'C' }] });
    const st = (rev, key) => ({ title: 'X', service: null, session: { id: 's1', revision: rev, songId: 'x',
      status: 'active', key, vamping: false, occurrenceId: null, sectionId: null, sequence: [] } });
    f.onStatus(st(1, 'D'));
    await sleep(5);
    f.onRig('song', { id: 'r', key: 'C', cued: null }); // the topic hasn't shown the transpose yet
    f.onStatus(st(2, 'E'));
    await sleep(5);
    assert.deepEqual(sent, [['transposeBy', 2], ['transposeBy', 2]], 'C → D, then D → E');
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

// ---- round 2 (native/docs/reviews/pl8-skeptic.md, "Round 2"): Q1 to Q4 are the reviewer's repros, ported

test('R2-1 (Q1): a status without a state while the song switch waits for its retry: the switch still happens',
  async () => {
    const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
    await until(() => w.rig.st.current === 'r-way' && w.rig.st.cued === 'r-good', 2000, 'settled');
    await sleep(1300);
    failOnce(w, 'selectSong', 'rate-limited');
    w.sf.md('END');
    w.sf.md('NEXT'); // Goodness of God: selectSong refused, retried in 260 ms
    await sleep(60);
    w.sf.raw(JSON.stringify({ type: 'status', status: { recovery: null } })); // a status the reader can't use
    w.sf.broadcast(); // the same session again
    await until(() => w.rig.st.current === 'r-good', 1500, 'Rig on SetFlow\'s song');
    await until(() => w.rig.heardKey('r-good') === 'Bb', 2500, 'in SetFlow\'s key');
  });

test('R2-1: what waits is held through the gap, not sent during it, and a new session replaces it', async () => {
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
  const st = (id, key) => ({ title: 'X', service: null, session: { id, revision: 1, songId: 'x', status: 'active',
    key, vamping: false, occurrenceId: null, sectionId: null, sequence: [] } });
  f.onStatus(st('s1', 'D'));
  await sleep(5);
  f.onStatus({ title: null, service: null, session: null });
  land(true);
  f.onRig('song', { id: 'r1', key: 'C' });
  await sleep(5);
  assert.deepEqual(sent, [['selectSong', 'r1']], 'nothing for the old session during the gap');
  f.onStatus(st('s2', 'E')); // another session: its own key, not the held one
  await sleep(5);
  assert.deepEqual(sent, [['selectSong', 'r1'], ['transposeBy', 4]]);
});

test('R2-2 (Q3): the same tonic in another mode is not transposed, and the status says why', async () => {
  const songs = [{ id: 'r-way', name: 'Way Maker', pc: 4, minor: true }, ...RIG_SONGS.slice(1)];
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'E')], rigSongs: songs, current: 'r-other' });
  await until(() => w.rig.st.current === 'r-way', 1000, 'song');
  await until(() => /SetFlow says E, Rig's song is Em; not transposed/.test(w.lastStatus().text), 1000, 'warning');
  assert.equal(w.lastStatus().state, 'warning');
  assert.equal(w.rig.names('transposeBy').length, 0);
});

test('R2-2: another tonic and another mode: the first key is not transposed; later changes follow as steps',
  async () => {
    const w = await world({ songs: [song('sf-good', 'Goodness of God', 'F#m')], rigSongs: RIG_SONGS,
      current: 'r-other' });
    await until(() => w.rig.st.current === 'r-good', 1000, 'song');
    await until(() => /SetFlow says F#m, Rig's song is A; not transposed/.test(w.lastStatus().text), 1000, 'warning');
    assert.equal(w.rig.names('transposeBy').length, 0, 'A and F#m: no guess');
    w.sf.setKey('G#m'); // the MD moves the song up a tone: Rig follows the step
    await until(() => w.rig.names('transposeBy').length === 1, 1000, 'the step');
    assert.deepEqual(w.rig.names('transposeBy')[0].args, [2]);
    assert.equal(w.rig.heardKey('r-good'), 'B');
  });

test('R2-2: with the modes agreeing, the first key is SetFlow\'s and each change is SetFlow\'s step', async () => {
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'F')], rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.heardKey('r-way') === 'F', 1000, 'F');
  w.rig.byHand.transposeBy(-2); // the keys player drops it a tone by hand (Eb)
  await sleep(30);
  w.sf.setKey('G'); // SetFlow goes up a tone: the player's key goes up a tone too
  await until(() => w.rig.names('transposeBy').length === 2, 1000, 'the step');
  assert.equal(w.rig.heardKey('r-way'), 'F');
});

test('R2-3 (Q2): Off while the press\'s control POST waits its turn: control is not taken', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'conductor' } });
  await until(() => w.sf.urls.some((u) => u.includes('/api/session/content')), 1000, 'sections fetched');
  const p = w.press('next'); // its POST waits about 1.1 s behind the sections GET
  await sleep(30);
  w.settings({ control: 'off' });
  const r = await p;
  await sleep(300);
  assert.equal(r.ok, false);
  assert.equal(w.sf.urls.filter((u) => u.startsWith('POST') && u.includes('/control')).length, 0);
  assert.equal(w.sf.sf.controllerId, 'md-control-view');
});

test('R2-4 (Q4): a swell(false) refused for good is tried again at SetFlow\'s next status', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { vamp: 'swell' } });
  await hello(w);
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  w.sf.md('VAMP');
  await until(() => w.rig.st.swell === true, 1000, 'swell on');
  failOnce(w, 'swell', 'failed');
  w.sf.md('NEXT');
  await sleep(100);
  w.sf.md('NEXT'); // another status, not vamping
  await until(() => w.rig.st.swell === false, 1000, 'the swell let go');
});

// ---- round 2: the parts of the fixes the repros don't reach (each found by reverting it alone)

/** A follower on a scripted Rig: `answer(name, args, n)` returns the act's promise (n: that action's count). */
async function bare(answer, settings = {}) {
  const { Follower } = await import('../../../plugins/setflow/lib/follower.js');
  const sent = [];
  const count = {};
  const f = new Follower({ act: (name, args) => {
    sent.push([name, ...args]);
    count[name] = (count[name] || 0) + 1;
    return answer(name, args, count[name]);
  }, log: () => {}, changed: () => {} }, settings);
  f.onRig('song', { id: 'r0', key: 'C' });
  f.onRig('snapshot', { songId: 'r0', n: null, count: 3 });
  f.onRig('library.index', { songs: [{ id: 'r0', name: 'Zero', key: 'C' }, { id: 'r1', name: 'X', key: 'C' },
    { id: 'r2', name: 'Two', key: 'C' }] });
  return { f, sent };
}
const refuse = () => Promise.reject(Object.assign(new Error('fake lag'), { code: 'rate-limited' }));
const stat = (id, rev, more = {}) => ({ title: more.title ?? 'Zero', service: more.service ?? null,
  session: { id, revision: rev, songId: 'x', status: 'active', key: more.key ?? 'C', vamping: !!more.vamping,
    occurrenceId: null, sectionId: null, sequence: [] } });

test('R2-1: a new session drops a song switch that still waited for its retry', async () => {
  const { f, sent } = await bare((name, args, n) => (name === 'selectSong' && n === 1 ? refuse()
    : Promise.resolve(true)));
  f.onStatus(stat('s1', 1, { title: 'X' }));
  await sleep(5);
  f.onStatus(stat('s2', 1, { title: 'Not in Rig' })); // the MD moved on to a song Rig lacks
  await sleep(400);
  assert.deepEqual(sent.filter((a) => a[0] === 'selectSong'), [['selectSong', 'r1']]);
});

test('R2-1: a new session drops a cue that still waited for its retry', async () => {
  const svc = { name: 'S', index: 0, items: [{ title: 'Zero', key: null }, { title: 'Two', key: null }] };
  const { f, sent } = await bare((name, args, n) => (name === 'cueSong' && n === 1 ? refuse()
    : Promise.resolve(true)));
  f.onStatus(stat('s1', 1, { service: svc }));
  await sleep(5);
  f.onStatus(stat('s2', 1)); // the same song again, no setlist: nothing to cue
  await sleep(400);
  assert.deepEqual(sent.filter((a) => a[0] === 'cueSong'), [['cueSong', 'r2']]);
});

test('R2-2: steps that wait add up', async () => {
  const { f, sent } = await bare((name, args, n) => (name === 'transposeBy' && n === 2 ? refuse()
    : Promise.resolve(true)));
  f.onStatus(stat('s1', 1, { key: 'D' })); // C → D: +2
  await sleep(5);
  f.onStatus(stat('s1', 2, { key: 'E' })); // +2, refused: waits for its retry
  await sleep(5);
  f.onStatus(stat('s1', 3, { key: 'F#' })); // another +2 while it waits
  await sleep(400);
  assert.deepEqual(sent.filter((a) => a[0] === 'transposeBy'), [['transposeBy', 2], ['transposeBy', 2],
    ['transposeBy', 4]]);
});

test('R2-2: a key change while the first key still waits for the switch replaces it (SetFlow\'s newest key)',
  async () => {
    let land;
    const { f, sent } = await bare((name) => (name === 'selectSong' ? new Promise((r) => { land = r; })
      : Promise.resolve(true)));
    f.onStatus(stat('s1', 1, { title: 'X', key: 'D' }));
    await sleep(5);
    f.onStatus(stat('s1', 2, { title: 'X', key: 'E' }));
    land(true);
    f.onRig('song', { id: 'r1', key: 'C' });
    await sleep(5);
    assert.deepEqual(sent, [['selectSong', 'r1'], ['transposeBy', 4]], 'C → E, once');
  });

test('R2-2: SetFlow\'s own mode changing mid-song sends nothing and says so (round 4: as a first-key mismatch)',
  async () => {
    const { f, sent } = await bare(() => Promise.resolve(true));
    f.onStatus(stat('s1', 1, { key: 'D' }));
    await sleep(5);
    f.onStatus(stat('s1', 2, { key: 'Em' }));
    await sleep(5);
    assert.deepEqual(sent, [['transposeBy', 2]]);
    assert.match(f.summary().text, /SetFlow changed mode \(Em\); not transposed/);
  });

test('R2-4: a swell(true) refused for good during a vamp is tried again at the next status', async () => {
  const { f, sent } = await bare((name, args, n) => (name === 'swell' && n === 1
    ? Promise.reject(Object.assign(new Error('fake'), { code: 'failed' })) : Promise.resolve(args[0])),
  { vamp: 'swell' });
  f.onStatus(stat('s1', 1));
  f.onStatus(stat('s1', 2, { vamping: true }));
  await sleep(5);
  f.onStatus(stat('s1', 3, { vamping: true })); // still vamping
  await sleep(5);
  assert.deepEqual(sent.filter((a) => a[0] === 'swell'), [['swell', true], ['swell', true]]);
});

// ---- round 3 (native/docs/reviews/pl8-skeptic.md, "Round 3"): T1 to T4 are the reviewer's repros, ported

/** The first `name` act is held `ms`, then refused with `code` (it never ran on Rig). */
const slowRefuse = (w, name, code, ms) => {
  const orig = w.rig.methods['rig.act'];
  let n = 0;
  w.host.methods['rig.act'] = async (a) => {
    if (a.name === name && n === 0) {
      n++;
      await sleep(ms);
      throw Object.assign(new Error('fake lag'), { code });
    }
    return orig(a);
  };
};

test('R3-1 (T1): a step in flight refused after the MD changed key again is not lost', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => w.rig.heardKey('r-way') === 'F', 1000, 'F');
  await sleep(100);
  slowRefuse(w, 'transposeBy', 'rate-limited', 60);
  w.sf.setKey('G'); // +2, in flight, then refused
  await sleep(20);
  w.sf.setKey('A'); // +2 more while it is in flight
  await until(() => w.rig.heardKey('r-way') === 'A', 1200, 'Rig in SetFlow\'s A');
  await sleep(300);
  assert.equal(w.rig.heardKey('r-way'), 'A', 'and it stays there');
});

test('R3-1 (T2): a first key in flight refused after the MD changed key is not lost', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  slowRefuse(w, 'transposeBy', 'busy', 60);
  await until(() => w.rig.st.current === 'r-way', 1000, 'switch');
  await sleep(10);
  w.sf.setKey('G'); // SetFlow F → G while the first key (E → F, +1) is in flight
  await until(() => w.rig.heardKey('r-way') === 'G', 1200, 'Rig in SetFlow\'s G');
  await sleep(300);
  assert.equal(w.rig.heardKey('r-way'), 'G');
});

test('R3-1: a step Rig answers false for is not counted as done (the next step still gets there)', async () => {
  const { f, sent } = await bare((name, args, n) => Promise.resolve(!(name === 'transposeBy' && n === 2)));
  f.onStatus(stat('s1', 1, { key: 'D' })); // C → D: +2
  await sleep(5);
  f.onStatus(stat('s1', 2, { key: 'E' })); // +2: Rig answers false (couldn't)
  await sleep(5);
  f.onStatus(stat('s1', 3, { key: 'F' })); // from D, the last key Rig got to: +3
  await sleep(5);
  assert.deepEqual(sent.filter((a) => a[0] === 'transposeBy'), [['transposeBy', 2], ['transposeBy', 2],
    ['transposeBy', 3]]);
});

test('R3-2 (T3): the same session id with another song is a new session', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => w.rig.st.current === 'r-way' && w.rig.st.cued === 'r-good', 2000, 'settled');
  const st = w.sf.status();
  w.sf.raw(JSON.stringify({ type: 'status', status: { recovery: null } }));
  // SetFlow restarted, and its session counter too: the same id now names Goodness of God
  const other = { ...st, title: 'Goodness of God', state: { ...st.state, songId: 'sf-good', performanceKey: 'Bb' } };
  w.sf.raw(JSON.stringify({ type: 'status', status: other }));
  await until(() => w.rig.st.current === 'r-good', 1000, 'Rig on SetFlow\'s song');
  await sleep(300);
  assert.equal(w.rig.heardKey('r-way'), 'F', 'the old song is not moved to the new song\'s key');
});

test('R3-2: with no song id, another title under the same session id is a new session', async () => {
  const { f, sent } = await bare(() => Promise.resolve(true));
  const st = (title) => ({ title, service: null, session: { id: 's1', revision: 1, songId: null, status: 'active',
    key: 'C', vamping: false, occurrenceId: null, sectionId: null, sequence: [] } });
  f.onStatus(st('Zero'));
  await sleep(5);
  f.onStatus(st('X'));
  await sleep(5);
  assert.deepEqual(sent, [['selectSong', 'r1']]);
});

test('R2-2 (T4): Rig E against SetFlow Em: nothing sent, a warning; then SetFlow\'s step moves it', async () => {
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'Em')], rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => /not transposed/.test(w.lastStatus().text), 1000, 'warning');
  w.sf.setKey('F#m');
  await sleep(300);
  assert.deepEqual(w.rig.names('transposeBy').map((a) => a.args[0]), [2]);
});

test('N-R3-1: a new session clears a waiting key step even when its own key can\'t be read', async () => {
  const { f, sent } = await bare((name, args, n) => (name === 'transposeBy' && n === 2 ? refuse()
    : Promise.resolve(true)));
  f.onStatus(stat('s1', 1, { key: 'D' }));
  await sleep(5);
  f.onStatus(stat('s1', 2, { key: 'E' })); // refused: waits for its retry
  await sleep(5);
  f.onStatus(stat('s2', 1, { key: '??' })); // the same Rig song, another session, a key nobody can read
  await sleep(400);
  assert.deepEqual(sent.filter((a) => a[0] === 'transposeBy'), [['transposeBy', 2], ['transposeBy', 2]]);
});

test('N-R3-2: a song switch held through a gap is dropped if the keys player picked a song meanwhile', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => w.rig.st.current === 'r-way' && w.rig.st.cued === 'r-good', 2000, 'settled');
  await sleep(1300);
  failOnce(w, 'selectSong', 'rate-limited');
  w.sf.md('END');
  w.sf.md('NEXT'); // Goodness of God: selectSong refused, retried in 260 ms
  await sleep(60);
  w.sf.raw(JSON.stringify({ type: 'status', status: { recovery: null } }));
  w.rig.byHand.selectSong('r-other'); // the keys player picks a song during the gap
  await sleep(300);
  w.sf.broadcast(); // the same session again
  await sleep(500);
  assert.equal(w.rig.st.current, 'r-other');
});

test('N-R3-3: the mode warning stays after a step, for the rest of the song (round 4)', async () => {
  const w = await world({ songs: [song('sf-way', 'Way Maker', 'Em')], rigSongs: RIG_SONGS, current: 'r-way' });
  await until(() => /not transposed/.test(w.lastStatus().text), 1000, 'warning');
  w.sf.setKey('F#m');
  await until(() => w.rig.names('transposeBy').length === 1, 1000, 'the step');
  await sleep(100);
  assert.match(w.lastStatus().text, /SetFlow says Em, Rig's song is E; not transposed/);
  w.sf.setKey('A'); // SetFlow now says a major key, as Rig's song is: still a mode change, nothing sent (R4-2)
  await until(() => /SetFlow changed mode \(A\); not transposed/.test(w.lastStatus().text), 1000, 'still warned');
  assert.equal(w.rig.names('transposeBy').length, 1);
});

test('R3-1: a step that timed out counts as done (it may still run), so the next step doesn\'t repeat it', async () => {
  const { f, sent } = await bare((name, args, n) => (name === 'transposeBy' && n === 2
    ? Promise.reject(Object.assign(new Error('fake'), { code: 'timeout' })) : Promise.resolve(true)));
  f.onStatus(stat('s1', 1, { key: 'D' })); // +2
  await sleep(5);
  f.onStatus(stat('s1', 2, { key: 'E' })); // +2: no answer from Rig
  await sleep(5);
  assert.match(f.summary().text, /no answer from Worship Rig/);
  f.onStatus(stat('s1', 3, { key: 'F' })); // from E: +1, not +3
  await sleep(5);
  assert.deepEqual(sent.filter((a) => a[0] === 'transposeBy'), [['transposeBy', 2], ['transposeBy', 2],
    ['transposeBy', 1]]);
});

// ---- round 4 (native/docs/reviews/pl8-skeptic.md, "Round 4"): U1 to U3 are the reviewer's repros, ported

test('R4-2 (U1): SetFlow relabels Em as G mid-song (Rig\'s song reads E): nothing sent, the warning stays',
  async () => {
    const w = await world({ songs: [song('sf-way', 'Way Maker', 'Em')], rigSongs: RIG_SONGS, current: 'r-way' });
    await until(() => /not transposed/.test(w.lastStatus().text), 1000, 'warning');
    w.sf.setKey('G');
    await until(() => /SetFlow changed mode \(G\); not transposed/.test(w.lastStatus().text), 1000, 'the warning');
    await sleep(200);
    assert.equal(w.rig.names('transposeBy').length, 0, 'a mode relabel moves nothing');
    w.sf.setKey('A'); // a step in the new mode: +2 from G, which Rig counts as at
    await until(() => w.rig.names('transposeBy').length === 1, 1000, 'the step');
    assert.deepEqual(w.rig.names('transposeBy')[0].args, [2]);
    assert.equal(w.lastStatus().state, 'warning', 'the warning stays for the song');
  });

test('R4-3 (U2): one status without a song id is not a new song', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => w.rig.st.current === 'r-way' && w.rig.st.cued === 'r-good', 2000, 'settled');
  w.sf.md('NEXT');
  await until(() => w.rig.st.scene === 0, 1000, 'verse');
  w.rig.byHand.selectSong('r-other');
  await sleep(40);
  const st = w.sf.status();
  w.sf.raw(JSON.stringify({ type: 'status', status: { ...st, state: { ...st.state, songId: null } } }));
  await sleep(150);
  w.sf.broadcast(); // and the next good one, with its song id again
  await sleep(300);
  assert.equal(w.rig.st.current, 'r-other', 'the keys player\'s song stays');
  assert.equal(w.rig.names('selectSong').length, 1);
});

test('R4-1 (U3): a transpose that timed out and was replaced leaves a warning for the rest of the song',
  async () => {
    const w = await world({ songs: [song('sf-way', 'Way Maker', 'F')], rigSongs: RIG_SONGS, current: 'r-way' });
    await until(() => w.rig.heardKey('r-way') === 'F', 1000, 'F');
    await sleep(100);
    slowRefuse(w, 'transposeBy', 'timeout', 60);
    w.sf.setKey('G'); // +2: times out (this fake never ran it)
    await sleep(20);
    w.sf.setKey('A'); // replaces it
    await until(() => w.rig.names('transposeBy').length === 2, 1000, 'the next step');
    await sleep(100);
    assert.match(w.lastStatus().text, /Rig didn't answer a transpose; check the key/);
    w.sf.setKey('B'); // another step that succeeds: the warning stays
    await until(() => w.rig.names('transposeBy').length === 3, 1000, 'another step');
    await sleep(100);
    assert.match(w.lastStatus().text, /Rig didn't answer a transpose; check the key/);
  });
