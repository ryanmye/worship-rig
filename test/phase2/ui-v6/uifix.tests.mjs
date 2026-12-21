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

  await T('UIFIX UI-10: MIDI Learn names the levels by place and the song’s instrument, never Keys / Pad / Extra / '
    + 'Bass', async () => {
    await toPerform();
    await setSlots(3);
    const names = await ev(() => [0, 1, 2].map((i) => document.querySelector(`[data-testid="v6-name-${i}"]`)
      .textContent));
    await openLearn();
    const rows = await ev(() => [...document.querySelectorAll(
      '#view-settings .st-learn-table tr[data-control^="slots."]')].map((tr) => tr.querySelector('th').textContent));
    assert.equal(rows[0], `Instrument 1 level (now ${names[0]})`);
    assert.equal(rows[1], `Instrument 2 level (now ${names[1]})`);
    assert.ok(rows.every((r) => !/^(Keys|Pad|Extra|Bass) level/.test(r)), rows.join());
    assert.equal(await ev(() => document.querySelector('#view-settings tr[data-control="slots.1.gain"] .st-learn')
      .getAttribute('aria-label')), `Learn Instrument 2 level (now ${names[1]})`);
    // the row follows a change of instrument at that place
    await ev(() => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.1.instrument`, { type: 'organ', id: 'church' });
    });
    await until(() => /^Instrument 2 level \(now (?!.*Pad)/.test(document.querySelector(
      '#view-settings tr[data-control="slots.1.gain"] th').textContent));
    await toPerform();
    await setSlots(3);
  });
}
