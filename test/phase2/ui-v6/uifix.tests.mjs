// UIFIX (2.1.x): the 2.1.0 UI review's clear fixes on the v6 Perform (UI-n ids, CONTRACT_CHANGES "UIFIX"). Run from
// run.mjs on its page; UI6_ONLY=UIFIX runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, song, settled, setSlots, assert, armPanics}
 */
export async function uifixTests(x) {
  const { T, page, ev, until, tid, setSlots, assert } = x;
  const toPerform = async () => {
    await ev(() => window.__rig.ctx.closeSettings?.());
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform' && !document.body.classList.contains('settings-open'));
  };
  const openLearn = async () => {
    await ev(() => window.__rig.ctx.openSettings({ section: 'midilearn' }));
    await until(() => document.body.classList.contains('settings-open')
      && !!document.querySelector('#view-settings tr[data-control="nextScene"]'));
  };
  const learnRow = (id) => ev((k) => document.querySelector(`#view-settings tr[data-control="${k}"] th`)
    ?.textContent || null, id);

  await T('UIFIX UI-3: one name, “snapshot”: Quick sheet, Edit › Song, MIDI Learn, the unnamed chip', async () => {
    await toPerform();
    await setSlots(2);
    // the Quick sheet's This song row
    await ev(() => window.__rig.views.v6.openQuick());
    await until(() => window.__rig.views.v6.quickOpen && !document.querySelector('[data-testid="quick-scenes"]')
      ?.hidden);
    const cap = await ev(() => document.querySelector('[data-testid="quick-scenes"] .qs-scenes-cap').textContent);
    assert.equal(cap, 'Save as snapshot');
    const titles = await ev(() => [...document.querySelectorAll('[data-testid="quick-scenes"] button')]
      .map((b) => b.title).join(' | '));
    assert.ok(/snapshot 1/.test(titles) && !/scene/i.test(titles), titles);
    await ev(() => window.__rig.views.v6.closeQuick());
    // Edit › Song: the section is "Snapshots", "No snapshots yet."
    await ev(() => window.__rig.ctx.setView('edit', { block: 'song' }));
    await until(() => !!document.querySelector('#view-edit [data-sec="song-scenes"]'));
    const sec = await ev(() => document.querySelector('#view-edit [data-sec="song-scenes"]').textContent);
    assert.match(sec, /^Snapshots/);
    assert.ok(!/scene/i.test(sec), sec);
    await toPerform();
    // Settings › MIDI Learn rows
    await openLearn();
    assert.deepEqual([await learnRow('nextScene'), await learnRow('prevScene')],
      ['Next snapshot', 'Previous snapshot']);
    await toPerform();
  });
}
