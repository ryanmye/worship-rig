// menu900-skeptic (native/docs/reviews/menu900-skeptic.md) S1, S2, S3: the reviewer's proofs, kept as fix tests
// (all three failed at dadc5cde). S1: the H-v2 Edit menu's search ↓ / Enter with a slot whose instrument is not
// available on this computer: the "(not available)" row is drawn above the search results, and ↓ / Enter went to it,
// never to the best match.
//   node test/phase2/edit-v2/run.mjs --only integration-menu900-skeptic
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mountPanelForTest, shutdown } from './harness.mjs';

let t = null;
after(async () => {
  await t?.close();
  await shutdown();
});

test('S1: search + Enter replaces a missing instrument with the best match', async () => {
  t = await mountPanelForTest('slot', { panelOpts: { slot: 1 } });
  await t.setParam('slots.1.instrument', { type: 'synth', id: 'no-such-synth' });
  await t.until(() => /no-such-synth \(not available\)/
    .test(document.querySelector('#view-edit .ev2-sent')?.textContent || ''));
  await t.click('#view-edit .ev2-slot-chg');
  await t.until(() => !document.querySelector('#view-edit .ev2-slot-menu').hidden);
  await t.page.focus('#view-edit .ev2-slot-msearch');
  await t.page.keyboard.type('bell');
  const best = await t.ev(() => document
    .querySelector('#view-edit .ev2-slot-mg[aria-label="Search results"] .ev2-slot-mi[data-value]')?.dataset.value);
  assert.ok(best, 'a result for "bell"');
  await t.page.keyboard.press('ArrowDown');
  const focused = await t.ev(() => document.activeElement?.dataset?.value);
  await t.page.focus('#view-edit .ev2-slot-msearch');
  await t.page.keyboard.press('Enter');
  await t.sleep(200);
  const now = await t.ev(() => {
    const s = window.__rig.store.currentSong().patch.slots[1].instrument;
    return `${s.type}:${s.id}`;
  });
  const menuHidden = await t.ev(() => document.querySelector('#view-edit .ev2-slot-menu').hidden);
  assert.deepEqual({ down: focused, enter: now, menuHidden }, { down: best, enter: best, menuHidden: true },
    '↓ goes to the first search result and Enter picks it');
});

// S2 (menu900-skeptic.md): CONTRACT.md "⌘. / Ctrl+. still panics" in Edit. The Chrome version (no app menu) panics
// through the controller's document keydown; the new search box stops every key's propagation.
test('S2: ⌘. in the Edit menu search box still panics (Chrome: the controller hears it)', async () => {
  await t.ev(() => {
    const e = window.__rig.engine;
    window.__offs = 0;
    const was = e.allNotesOff.bind(e);
    e.allNotesOff = (...a) => {
      window.__offs += 1;
      return was(...a);
    };
  });
  if (await t.ev(() => document.querySelector('#view-edit .ev2-slot-menu').hidden)) {
    await t.click('#view-edit .ev2-slot-chg');
  }
  await t.until(() => !document.querySelector('#view-edit .ev2-slot-menu').hidden);
  await t.page.focus('#view-edit .ev2-slot-mi[data-value]');
  await t.page.keyboard.press('Meta+Period');
  const onRow = await t.ev(() => window.__offs);
  await t.page.focus('#view-edit .ev2-slot-msearch');
  await t.page.keyboard.press('Meta+Period');
  const inSearch = await t.ev(() => window.__offs) - onRow;
  assert.deepEqual({ onRow, inSearch }, { onRow: 1, inSearch: 1 });
});

// S3 (menu900-skeptic.md): Enter in the EMPTY search box (e.g. after the first Esc cleared it) picks the first row of
// the list (Recent's first, else the first built-in), a sound change nobody asked for.
test('S3: Enter in an empty search box changes nothing', async () => {
  await t.setParam('slots.1.instrument', { type: 'synth', id: 'bell' });
  await t.sleep(200);
  if (!(await t.ev(() => document.querySelector('#view-edit .ev2-slot-menu').hidden))) {
    await t.page.keyboard.press('Escape');
  }
  await t.click('#view-edit .ev2-slot-chg');
  await t.until(() => !document.querySelector('#view-edit .ev2-slot-menu').hidden);
  await t.page.focus('#view-edit .ev2-slot-msearch');
  await t.page.keyboard.type('x');
  await t.page.keyboard.press('Escape'); // the first Esc empties the box and leaves the focus in it
  await t.page.keyboard.press('Enter');
  await t.sleep(200);
  const now = await t.ev(() => {
    const s = window.__rig.store.currentSong().patch.slots[1].instrument;
    return `${s.type}:${s.id}`;
  });
  assert.equal(now, 'synth:bell');
});
