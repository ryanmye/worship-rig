// Lane PL8: Rig as a SetFlow controller (D39, Ryan 2026-11-28) through action.invoke, as Rig sends it for a pedal or
// MIDI Learn press (PL7 step 4): off by default; SetFlow's approved-clicker path (NEXT / PREVIOUS only); and full
// conductor, opt-in and always on the status line (SetFlow has no auth).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, song, until, sleep, RIG_SONGS, MANIFEST } from './lib/setflow/world.mjs';

const SET = () => [song('sf-way', 'Way Maker', 'E'), song('sf-good', 'Goodness of God', 'A')];
const ready = (w) => until(() => w.sf.received.some((m) => m.type === 'hello')
  && w.follower.sf.sections.size === 3, 2500, 'connected (a clicker request may hold the content fetch 1.1 s)');
const sentOf = (w, type) => w.sf.received.filter((m) => m.type === type);

test('every export the manifest lists is a command the plugin knows', () => {
  const names = MANIFEST.permissions.exports.map((e) => e.name);
  assert.deepEqual(names, ['next', 'previous', 'repeat', 'vamp', 'end', 'jump.verse', 'jump.chorus', 'jump.bridge']);
});

test('control off (the default): a press is refused and nothing reaches SetFlow', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  await ready(w);
  const r = await w.press('next');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'failed');
  assert.equal(sentOf(w, 'command').length + sentOf(w, 'input').length, 0);
  assert.equal(w.sf.urls.filter((u) => u.startsWith('POST')).length, 0, 'no pairing request, no control taken');
  assert.doesNotMatch(w.lastStatus().text, /CONTROL|Clicker/);
});

test('clicker: asks the MD once, waits for approval, then sends NEXT / PREVIOUS as an input only', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'clicker' } });
  await ready(w);
  await until(() => w.sf.inputs.pending.length === 1, 1000, 'pairing request');
  const id = w.sf.hello();
  assert.equal(w.sf.inputs.pending[0].clientId, id);
  await until(() => /waiting for the MD/.test(w.lastStatus().text), 500, 'status says it waits');
  const early = await w.press('next');
  assert.equal(early.ok, false);
  assert.match(early.error.message, /approve/);
  assert.equal(sentOf(w, 'input').length, 0);
  w.sf.approve(id);
  await until(() => /^Clicker · /.test(w.lastStatus().text), 500, 'approved status');
  const r = await w.press('next');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(sentOf(w, 'input').map((m) => m.command.type), ['NEXT']);
  assert.equal(w.sf.sf.session.status, 'active');
  await until(() => w.rig.st.scene === 0, 1000, 'and Rig follows the section it caused');
  assert.equal((await w.press('previous')).ok, true);
  for (const name of ['repeat', 'vamp', 'end', 'jump.chorus']) {
    const x = await w.press(name);
    assert.equal(x.ok, false, name);
    assert.match(x.error.message, /full conductor/);
  }
  assert.equal(sentOf(w, 'input').length, 2, 'only NEXT and PREVIOUS ever went');
  assert.equal(sentOf(w, 'command').length, 0, 'never a conductor command');
  assert.equal(w.sf.urls.filter((u) => u.includes('/api/session/control')).length, 0, 'never took control');
  assert.equal(w.sf.inputs.pending.length, 0);
  assert.equal(w.sf.urls.filter((u) => u.includes('/api/inputs/request')).length, 1, 'asked once');
});

test('full conductor: takes control on the first press, then every command with the current revision', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'conductor' } });
  await ready(w);
  await until(() => /^FULL CONTROL \(the MD has it\) · /.test(w.lastStatus().text), 500, 'visible before any press');
  assert.equal(w.sf.urls.filter((u) => u.includes('/api/session/control')).length, 0, 'no takeover until a press');
  const r1 = await w.press('next');
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(w.sf.sf.controllerId, w.sf.hello(), 'Rig conducts now');
  // two quick presses: the second carries the revision the first one's answer gave (never refused as stale)
  const [a, b] = await Promise.all([w.press('next'), w.press('repeat')]);
  assert.equal(a.ok && b.ok, true, JSON.stringify([a, b]));
  const cmds = sentOf(w, 'command').map((m) => m.envelope);
  assert.deepEqual(cmds.map((e) => e.command.type), ['NEXT', 'NEXT', 'REPEAT']);
  assert.deepEqual(cmds.map((e) => e.expectedRevision), [0, 1, 2]);
  assert.ok(cmds.every((e) => e.controllerId === w.sf.hello() && e.source === 'midi'));
  assert.equal(new Set(cmds.map((e) => e.commandId)).size, 3);
  // jump to the bridge: the next bridge visit, by its occurrence
  const j = await w.press('jump.bridge');
  assert.equal(j.ok, true, JSON.stringify(j));
  const jump = sentOf(w, 'command').pop().envelope.command;
  assert.deepEqual(jump, { type: 'JUMP', sectionId: 'sf-way-b', targetOccurrenceId: 'occ-5' });
  await until(() => w.rig.st.scene === 2, 1000, 'Rig follows the jump to the bridge');
  assert.equal((await w.press('vamp')).ok, true);
  assert.equal((await w.press('end')).ok, true);
  assert.equal(w.sf.sf.session.status, 'ended');
  await until(() => w.rig.names('fadeOutAll').length === 1, 1000, 'the end fades');
  // the MD takes control back in SetFlow; the next press takes it again (the user opted into this)
  w.sf.sf.controllerId = 'md-control-view';
  w.sf.broadcast();
  await sleep(20);
  assert.equal((await w.press('next')).ok, true, 'NEXT after the end loads the setlist\'s next song');
  assert.equal(w.sf.urls.filter((u) => u.includes('/api/session/control')).length, 2);
  await until(() => w.rig.st.current === 'r-good', 1000, 'Rig follows the next song');
});

test('a refused command is reported, a press while disconnected fails, more than 4 waiting are refused', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'conductor' } });
  await ready(w);
  assert.equal((await w.press('next')).ok, true);
  assert.equal((await w.press('end')).ok, true);
  // SetFlow refuses REPEAT after the end: the press answers failed with SetFlow's reason
  const refused = await w.press('repeat');
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /ended/);
  assert.equal(w.conductor.stats.rejected, 1);
  w.sf.drop(true);
  await until(() => w.lastStatus().state === 'retrying', 500, 'retrying');
  assert.match(w.lastStatus().text, /^FULL CONTROL/, 'still visible while retrying');
  const off = await w.press('next');
  assert.equal(off.ok, false);
  assert.match(off.error.message, /not connected/);
  w.sf.up();
  await until(() => w.lastStatus().state === 'ok', 1000, 'back');
  // flood: SetFlow answers slowly (held), so presses pile up behind the first
  const send = w.sf.methods['net.ws.send'];
  let release;
  const held = new Promise((r) => { release = r; });
  w.host.methods['net.ws.send'] = async (args) => {
    await held;
    return send(args);
  };
  const presses = Array.from({ length: 6 }, () => w.press('next'));
  await sleep(30);
  release();
  const results = await Promise.all(presses);
  assert.equal(results.filter((r) => !r.ok && r.error.code === 'busy').length, 2, 'the 5th and 6th');
  assert.ok(results.slice(0, 4).every((r) => r.ok), JSON.stringify(results.slice(0, 4)));
});
