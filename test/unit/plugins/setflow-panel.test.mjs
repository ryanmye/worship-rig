// Lane SETFLOW11: SetFlow 1.1's own test/panel.test.mjs (import paths changed). The SetFlow tab in Perform's
// sidebar (plugin API 1.1 "panel", PANEL.md). The items against PANEL.md's
// rules (test/lib/fake-panel.mjs), what each state shows, input from the panel (the Follow switches write the
// plugin's settings through settings.set; the buttons are the pedal's commands), and the throttling (gathered
// updates, Rig's buckets, nothing while hidden).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, song, until, sleep, RIG_SONGS } from './lib/setflow/world.mjs';
import { checkItems, countItems } from './lib/setflow/fake-panel.mjs';
import { panelItems, panelUpdates, layoutKey, flatItems, Panel, MIN_GAP_MS, SETTINGS_PATH } from
  '../../../plugins/setflow/lib/panel.js';

const SET = () => [song('sf-way', 'Way Maker', 'E'), song('sf-good', 'Goodness of God', 'A')];
const clean = (w) => assert.deepEqual(w.host.invalid, [], 'every message valid (panel calls by PANEL.md\'s rules)');
const byId = (items, id) => flatItems(items).find((i) => i.id === id);

/** A PanelView with everything normal: connected, a song, control off. */
const view = (more = {}) => ({
  configured: true, host: '192.168.1.20', conn: 'open', why: '', summary: { state: 'ok', text: 'Way Maker · Chorus' },
  playing: true, title: 'Way Maker', section: 'Chorus', sfKey: 'F', rigKey: 'F', keyWarn: false,
  next: { title: 'Goodness of God', key: 'A' }, followSong: true, followKey: true, control: 'off', approved: false,
  otherConducts: false, press: null, ...more,
});

// ---- the items, as Rig would check them

test('every panel the plugin can draw is valid by PANEL.md (types, fields, ids, strings, ≤ 48 items)', () => {
  const long = 'A very long song title that goes on and on, far past anything a sidebar shows'.repeat(4);
  const views = [];
  for (const configured of [true, false]) {
    for (const conn of ['open', 'connecting', 'retrying', 'bad-config']) {
      for (const control of ['off', 'clicker', 'conductor']) {
        for (const approved of [true, false]) {
          for (const next of [undefined, null, { title: 'Next', key: null }, { title: null, key: 'G' }]) {
            views.push(view({ configured, conn, control, approved, next, host: configured ? '10.0.0.2' : null }));
          }
        }
      }
    }
  }
  views.push(view({ playing: false, title: null, section: null, sfKey: null, rigKey: null }));
  views.push(view({ summary: { state: 'warning', text: '"Build My Life": no Rig song' }, keyWarn: true }));
  views.push(view({ followSong: false, followKey: false, otherConducts: true, control: 'conductor' }));
  views.push(view({ press: { label: 'Next', ok: false, text: 'SetFlow control is off (the plugin\'s settings)' } }));
  views.push(view({ conn: 'retrying', why: 'the host (public) is not on the local network' }));
  for (const v of views) {
    const items = panelItems(v);
    assert.deepEqual(checkItems(items), [], JSON.stringify(v));
    assert.ok(countItems(items) <= 48);
  }
  // a title longer than Rig shows is Rig's to cut (it is not refused): only the checker's lint flags it
  const items = panelItems(view({ title: long }));
  assert.deepEqual(checkItems(items, { lint: false }), []);
  // the full panel: 15 items, 8 buttons in three rows
  const full = panelItems(view());
  assert.equal(countItems(full), 23);
  assert.deepEqual(flatItems(full).filter((i) => i.type === 'button').map((i) => i.id),
    ['previous', 'next', 'repeat', 'vamp', 'end', 'jump-verse', 'jump-chorus', 'jump-bridge']);
});

test('the checker itself refuses what Rig refuses (so the test above means something)', () => {
  const ok = [{ type: 'text', id: 'a', text: 'x', tone: 'muted' }];
  assert.deepEqual(checkItems(ok), []);
  assert.notDeepEqual(checkItems([{ type: 'text', id: 'a', text: 'x', tone: 'loud' }]), []);
  assert.notDeepEqual(checkItems([{ type: 'button', label: 'no id' }]), []);
  assert.notDeepEqual(checkItems([{ type: 'button', id: 'Next', label: 'caps' }]), []);
  assert.notDeepEqual(checkItems([{ type: 'text', id: 'a', text: 'x' }, { type: 'row', items: [{ type: 'button',
    id: 'a', label: 'twice' }] }]), []);
  assert.notDeepEqual(checkItems([{ type: 'heading', text: '' }]), []);
  assert.notDeepEqual(checkItems([{ type: 'heading', text: 'x', tone: 'warn' }]), [], 'a field not in the table');
  assert.notDeepEqual(checkItems([{ type: 'row', items: [{ type: 'text', text: 'x' }] }]), []);
  assert.notDeepEqual(checkItems([{ type: 'video', id: 'v' }]), []);
  assert.match(checkItems(Array.from({ length: 49 }, (_, i) => ({ type: 'heading', text: `${i}` })))[0], /too-large/);
});

// ---- state → panel

test('not set up: the status says so, a hint names the place to fix it, and only the Follow switches show', () => {
  const items = panelItems(view({ configured: false, host: null, conn: 'bad-config' }));
  assert.equal(byId(items, 'conn').text, 'SetFlow isn\'t set up');
  assert.equal(byId(items, 'hint').text, `Set SetFlow's address in ${SETTINGS_PATH}`);
  assert.equal(SETTINGS_PATH, 'Settings › Plugins › SetFlow');
  assert.deepEqual(flatItems(items).filter((i) => i.id).map((i) => i.id), ['conn', 'hint', 'follow-song',
    'follow-key']);
});

test('connected / waiting / not reachable, with the host and the reason', () => {
  assert.equal(byId(panelItems(view()), 'conn').text, 'Connected to 192.168.1.20');
  assert.equal(byId(panelItems(view({ conn: 'connecting' })), 'conn').text, 'Waiting for SetFlow at 192.168.1.20');
  const away = panelItems(view({ conn: 'retrying', why: 'SetFlow went away' }));
  assert.equal(byId(away, 'conn').text, 'Not reachable: SetFlow went away');
  assert.equal(byId(away, 'note').text, 'Rig keeps playing what it was playing');
  assert.equal(byId(away, 'control-note').text, 'Control is off. Turn it on in Settings › Plugins › SetFlow');
  // the follower's warning (the status line's) shows under the status, in the warning tone
  const warn = panelItems(view({ summary: { state: 'warning', text: '"Build My Life": no Rig song' } }));
  assert.deepEqual(byId(warn, 'note'), { type: 'text', id: 'note', text: '"Build My Life": no Rig song',
    tone: 'warn' });
});

test('now: song, section, SetFlow\'s key and Rig\'s, next song', () => {
  const items = panelItems(view({ rigKey: 'E', followKey: false }));
  assert.equal(byId(items, 'song').text, 'Way Maker');
  assert.equal(byId(items, 'section').text, 'Section: Chorus');
  assert.equal(byId(items, 'key').text, 'Key: F in SetFlow · Rig plays E (not following)');
  assert.equal(byId(items, 'next-song').text, 'Next: Goodness of God (A)');
  assert.equal(byId(panelItems(view({ next: null })), 'next-song').text, 'Next: none, this is the last song');
  assert.equal(byId(panelItems(view({ keyWarn: true })), 'key').tone, 'warn');
  const idle = panelItems(view({ playing: false, title: null, section: null }));
  assert.deepEqual([byId(idle, 'song').text, byId(idle, 'song').tone], ['SetFlow plays nothing yet', 'muted']);
});

test('buttons: off greys all with the reason; clicker enables Next/Previous once approved; conductor all', () => {
  const enabled = (v) => flatItems(panelItems(v)).filter((i) => i.type === 'button' && !i.disabled).map((i) => i.id);
  assert.deepEqual(enabled(view({ control: 'off' })), []);
  assert.deepEqual(enabled(view({ control: 'clicker', approved: false })), []);
  assert.match(byId(panelItems(view({ control: 'clicker' })), 'control-note').text, /Waiting for the MD to approve/);
  assert.deepEqual(enabled(view({ control: 'clicker', approved: true })), ['previous', 'next']);
  assert.match(byId(panelItems(view({ control: 'clicker', approved: true })), 'control-note').text,
    /Full conductor has the rest/);
  assert.deepEqual(enabled(view({ control: 'conductor' })), ['previous', 'next', 'repeat', 'vamp', 'end',
    'jump-verse', 'jump-chorus', 'jump-bridge']);
  assert.equal(byId(panelItems(view({ control: 'conductor', otherConducts: true })), 'control-note').text,
    'Full control: a press takes over from the MD');
  // not connected: nothing can be pressed, whatever the setting
  assert.deepEqual(enabled(view({ control: 'conductor', conn: 'retrying' })), []);
  assert.equal(byId(panelItems(view({ control: 'conductor', conn: 'retrying' })), 'control-note').text,
    'SetFlow isn\'t connected');
});

test('updates: a change is one panel.update with only the changed props; a layout change is a new panel.set', () => {
  const a = panelItems(view());
  const b = panelItems(view({ section: 'Bridge', control: 'conductor' }));
  assert.equal(layoutKey(a), layoutKey(b));
  const u = panelUpdates(a, b);
  assert.deepEqual(u.find((x) => x.id === 'section'), { id: 'section', props: { text: 'Section: Bridge' } });
  assert.deepEqual(u.find((x) => x.id === 'repeat'), { id: 'repeat', props: { disabled: false } });
  assert.equal(u.length, 10, 'section, the control line and 8 buttons');
  assert.deepEqual(panelUpdates(a, a), []);
  assert.notEqual(layoutKey(a), layoutKey(panelItems(view({ configured: false }))));
});

// ---- the panel against the fake Rig, end to end

test('start: a panel.set at once (even before panel.shown), then the live state once shown', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-other' });
  await until(() => w.rigPanel.items, 1000, 'panel.set');
  assert.equal(w.rigPanel.count('panel.set'), 1);
  w.rigPanel.shown(true);
  await until(() => w.rig.st.current === 'r-way', 2000, 'followed');
  await until(() => w.rigPanel.get('key').text === 'Key: E in SetFlow · Rig plays E', 1000, 'the key line');
  w.sf.setKey('F'); // the MD changes the key: Rig follows, the panel shows both
  await until(() => w.rigPanel.get('key').text === 'Key: F in SetFlow · Rig plays F', 1000, 'SetFlow and Rig in F');
  assert.equal(w.rigPanel.get('conn').text, 'Connected to setflow.local');
  assert.equal(w.rigPanel.get('song').text, 'Way Maker');
  assert.equal(w.rigPanel.get('next-song').text, 'Next: Goodness of God (A)');
  w.sf.md('NEXT');
  await until(() => w.rigPanel.get('section').text === 'Section: Verse 1', 1000, 'section');
  assert.equal(w.rigPanel.count('panel.set'), 1, 'the rest were updates');
  clean(w);
});

test('a Follow switch writes the setting (settings.set); the form\'s change shows in the panel too', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  w.rigPanel.shown(true);
  await until(() => w.rigPanel.get('follow-song'), 1000, 'panel');
  assert.equal(w.rigPanel.get('follow-song').value, true);
  w.rigPanel.input('follow-song', false);
  await until(() => w.plugin.settings.followSong === false, 1000, 'stored as the setting');
  assert.deepEqual(w.rigPanel.calls.find((c) => c.method === 'settings.set').args, { values: { followSong: false } });
  assert.equal(w.follower.settings.followSong, false, 'the follower uses it');
  assert.equal(w.rigPanel.get('follow-song').value, false);
  // the form (Settings › Plugins) turns Follow the key off: the panel's switch follows
  w.settings({ followKey: false });
  await until(() => w.rigPanel.get('follow-key').value === false, 1000, 'the panel shows the form\'s change');
  assert.equal(w.rigPanel.count('settings.set'), 1, 'the panel never writes back what the form set');
  clean(w);
});

test('a Rig without settings.set: the switch holds for this run, and the form\'s next change wins', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way',
    panel: { settingsSet: 'unknown-method' } });
  w.rigPanel.shown(true);
  await until(() => w.rigPanel.get('follow-song'), 1000, 'panel');
  w.rigPanel.input('follow-song', false);
  await until(() => w.follower.settings.followSong === false, 1000, 'the override');
  assert.equal(w.plugin.settings.followSong, true, 'Rig\'s stored setting is unchanged');
  // another setting in the form leaves the override; the form changing followSong itself replaces it
  w.settings({ cueNext: false });
  await sleep(30);
  assert.equal(w.follower.settings.followSong, false);
  w.settings({ followSong: false });
  await sleep(10);
  w.settings({ followSong: true });
  await until(() => w.follower.settings.followSong === true, 1000, 'the form wins');
  await until(() => w.rigPanel.get('follow-song').value === true, 1000, 'and the panel shows it');
  clean(w);
});

test('a refused settings.set (invalid) draws the switch back where the setting is', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', panel: { settingsSet: 'invalid' } });
  w.rigPanel.shown(true);
  await until(() => w.rigPanel.get('follow-key'), 1000, 'panel');
  w.rigPanel.input('follow-key', false);
  assert.equal(w.rigPanel.get('follow-key').value, false, 'Rig drew the flip');
  await until(() => w.rigPanel.count('settings.set') === 1, 1000, 'asked');
  await until(() => w.rigPanel.get('follow-key').value === true, 1000, 'corrected by panel.update');
  assert.equal(w.follower.settings.followKey, true);
  clean(w);
});

test('panel buttons are the pedal\'s commands: conductor sends NEXT; control off says why and sends nothing',
  async () => {
    const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'conductor' } });
    w.rigPanel.shown(true);
    await until(() => w.follower.sf.sections.size === 3 && w.rigPanel.get('next')
      && w.rigPanel.get('next').disabled === false, 2500, 'connected, buttons on');
    w.rigPanel.input('next');
    await until(() => w.sf.received.some((m) => m.type === 'command'), 2000, 'a command');
    assert.equal(w.sf.received.find((m) => m.type === 'command').envelope.command.type, 'NEXT');
    await until(() => w.rigPanel.get('control-note').text === 'Next: sent', 1000, 'the answer shows');
    w.rigPanel.input('jump-bridge');
    await until(() => w.sf.received.filter((m) => m.type === 'command').length === 2, 2000, 'the jump');
    assert.equal(w.sf.received.filter((m) => m.type === 'command')[1].envelope.command.type, 'JUMP');
    // control off from the form: the buttons grey, a press (an old screen) says why and sends nothing
    w.settings({ control: 'off' });
    await until(() => w.rigPanel.get('repeat').disabled === true, 1000, 'greyed');
    w.rigPanel.input('repeat');
    await until(() => /^Repeat: SetFlow control is off/.test(w.rigPanel.get('control-note').text), 1000, 'why');
    assert.equal(w.rigPanel.get('control-note').tone, 'warn');
    assert.equal(w.sf.received.filter((m) => m.type === 'command').length, 2);
    clean(w);
  });

test('clicker: Next and Previous only after the MD approves; the panel says it waits', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way', settings: { control: 'clicker' } });
  w.rigPanel.shown(true);
  await until(() => w.sf.inputs.pending.length === 1, 2000, 'pairing request');
  await until(() => /Waiting for the MD/.test(w.rigPanel.get('control-note').text), 1000, 'waits');
  assert.equal(w.rigPanel.get('next').disabled, true);
  w.sf.approve(w.sf.hello());
  await until(() => w.rigPanel.get('next').disabled === false, 1000, 'approved');
  assert.equal(w.rigPanel.get('repeat').disabled, true, 'Repeat needs the full conductor');
  w.rigPanel.input('next');
  await until(() => w.sf.received.some((m) => m.type === 'input'), 1000, 'an input');
  assert.deepEqual(w.sf.received.find((m) => m.type === 'input').command, { type: 'NEXT' });
  clean(w);
});

test('throttled: a burst of 30 section changes is a few updates, under Rig\'s buckets; nothing while hidden',
  async () => {
    const w = await world({ songs: [song('sf-way', 'Way Maker', 'E')], rigSongs: RIG_SONGS, current: 'r-way',
      settings: { control: 'conductor' } });
    w.rigPanel.shown(true);
    await until(() => w.follower.sf.sections.size === 3, 2500, 'sections');
    await sleep(150);
    const before = w.rigPanel.calls.length;
    const t0 = Date.now();
    // a section change every 10 ms for 300 ms (a fast MD, or a run of statuses): 31 changes the panel shows
    for (let i = 0; i < 30; i++) {
      w.sf.md(i % 2 ? 'PREVIOUS' : 'NEXT');
      await sleep(10);
    }
    w.sf.md('NEXT');
    await sleep(300);
    const burst = w.rigPanel.calls.slice(before).filter((c) => c.method.startsWith('panel.'));
    const ms = Date.now() - t0;
    // gathered: ≤ 1 flush per MIN_GAP_MS (one update: the section line), so far under panel.update's 20 a second
    assert.ok(burst.length <= Math.ceil(ms / MIN_GAP_MS) + 2, `${burst.length} panel calls in ${ms} ms`);
    assert.ok(burst.length <= 12, `${burst.length} calls for 31 changes`);
    assert.equal(w.rigPanel.get('section').text, 'Section: Chorus', 'ends on the last section');
    // hidden: SetFlow moves on, nothing is sent; shown again: one catch-up
    w.rigPanel.shown(false);
    await sleep(20);
    const hidden = w.rigPanel.calls.length;
    for (let i = 0; i < 5; i++) w.sf.md('NEXT');
    await sleep(300);
    assert.equal(w.rigPanel.calls.length, hidden, 'no panel call while hidden');
    assert.ok(w.panel.stats.skippedHidden > 0);
    w.rigPanel.shown(true);
    await until(() => w.rigPanel.get('section').text !== 'Section: Chorus', 1000, 'caught up when shown');
    assert.ok(w.rigPanel.calls.length - hidden <= 3, 'one flush');
    clean(w);
  });

test('settings.set stays under Rig\'s 4 a second, burst 8: a switch flicked 20 times ends where the user left it',
  async () => {
    const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
    w.rigPanel.shown(true);
    await until(() => w.rigPanel.get('follow-song'), 1000, 'panel');
    for (let i = 0; i < 20; i++) w.rigPanel.input('follow-song', i % 2 === 1);
    await sleep(100);
    assert.ok(w.rigPanel.count('settings.set') <= 8, `${w.rigPanel.count('settings.set')} in the burst`);
    await until(() => w.plugin.settings.followSong === true && w.rigPanel.count('settings.set') <= 9
      && w.rigPanel.get('follow-song').value === true, 2000, 'the last flick (on) wins');
    await sleep(1500);
    // the flicks that waited went together, the newest value winning: not one call per flick queued up behind Rig's
    // bucket (which would take 3 s and pass through every value on the way)
    assert.ok(w.rigPanel.count('settings.set') <= 9, `${w.rigPanel.count('settings.set')} settings.set in all`);
    assert.equal(w.plugin.settings.followSong, true);
    clean(w);
  });

test('Rig loses the panel (panel.update answers invalid): the plugin sets it all again', async () => {
  const w = await world({ songs: SET(), rigSongs: RIG_SONGS, current: 'r-way' });
  w.rigPanel.shown(true);
  await until(() => w.rigPanel.get('song') && w.rigPanel.get('song').text === 'Way Maker', 2000, 'panel');
  w.rigPanel.items = [{ type: 'heading', text: 'gone' }]; // Rig forgot it (the next update's id is unknown)
  w.sf.md('NEXT');
  await until(() => w.rigPanel.get('section') && w.rigPanel.get('section').text === 'Section: Verse 1', 3000,
    'set again');
  assert.equal(w.rigPanel.count('panel.set'), 2);
});

test('Panel unit: a refusal for good (no-permission) stops it; rate-limited tries again later', async () => {
  const calls = [];
  let answer = { code: 'rate-limited' };
  const p = new Panel({ call: async (m, a) => {
    calls.push(m);
    if (answer) throw Object.assign(new Error('x'), answer);
  }, build: () => panelItems(view()), log: () => {} });
  p.changed();
  await until(() => calls.length === 1, 500, 'first');
  answer = null;
  await until(() => calls.length === 2 && p.sent, 2000, 'tried again after rate-limited');
  answer = { code: 'no-permission' };
  p.onShown({ shown: true });
  p.o.build = () => panelItems(view({ section: 'Bridge' }));
  p.changed();
  await until(() => p.dead, 1000, 'gave up');
  const n = calls.length;
  p.changed();
  await sleep(250);
  assert.equal(calls.length, n);
});
