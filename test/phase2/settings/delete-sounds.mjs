// Settings suite, "mac" mode: Settings › Sounds & Samples › "Delete sounds…" (lane DELSOUNDS,
// views/settings-delete-samples.js) against mac.mjs's fake window.rig (deletableSamples / trashUserSamples standing in
// for the native shell, RigSamples.swift + rig_hostkit). What the shell and hostkit do with the ids (paths, the Trash,
// the manifest rewrite) is tested in native/core/tests/hostkit/test_sample_delete.cpp; the members' call shapes in
// test/unit/native-shell/samples.test.mjs.
import path from 'node:path';
import assert from 'node:assert/strict';

/** The shell's list: a category pack (two sounds with their own folders and one whose folder is already gone), a pack
 *  whose two sounds share a folder, a GarageBand import, and one the app can't delete (its pack folder is a link). */
export const FAKE_DELETABLE = {
  instruments: [
    { id: 'user:sk-demo-grand', name: 'Demo Grand (Sunday Keys)', pack: 'sunday-keys-piano', alone: true,
      blocked: null },
    { id: 'user:sk-felt', name: 'Felt Piano (Sunday Keys)', pack: 'sunday-keys-piano', alone: true, blocked: null },
    { id: 'user:sk-gone', name: 'Old Upright (Sunday Keys)', pack: 'sunday-keys-piano', alone: true, missing: true,
      blocked: null },
    { id: 'user:twin-a', name: 'Twin A', pack: 'twins', alone: false, blocked: null },
    { id: 'user:twin-b', name: 'Twin B', pack: 'twins', alone: false, blocked: null },
    { id: 'user:yamaha-grand-piano', name: 'Yamaha Grand Piano (Logic)', pack: 'yamaha-grand-piano', alone: true,
      blocked: null },
    { id: 'user:linked', name: 'Linked Pad', pack: 'linked', alone: true, blocked: 'the pack folder is a link' },
  ],
  packs: [
    { slug: 'sunday-keys-piano', count: 3, entries: 3, whole: true, blocked: null },
    { slug: 'twins', count: 2, entries: 2, whole: true, blocked: null },
    { slug: 'yamaha-grand-piano', count: 1, entries: 1, whole: true, blocked: null },
    { slug: 'linked', count: 1, entries: 1, whole: false, blocked: 'the pack folder is a link' },
  ],
};

/**
 * @param {{page: import('playwright').Page, T: Function, ev: Function, until: Function, openSettings: Function,
 *   calls: Function, SHOTS: string, closeSettings: Function}} d  mac.mjs's helpers
 */
export async function runDeleteSoundsTests({ page, T, ev, until, openSettings, calls, SHOTS, closeSettings }) {
  const dlg = '[data-testid="del-dialog"]';
  const text = (s) => page.textContent(s);
  const rows = () => ev(() => [...document.querySelectorAll('.st-del-row')].map((r) => ({
    id: r.dataset.id, name: r.querySelector('.st-del-name').textContent,
    flag: r.querySelector('.st-del-flag')?.textContent || '', checked: r.querySelector('input').checked,
    disabled: r.querySelector('input').disabled })));
  const pick = (id) => page.click(`[data-testid="del-pick-${id}"]`);

  await T('Delete sounds: one quiet button (Mac app); the list has only added sounds; blocked ones can’t be ticked',
    async () => {
      // songs on two of the sounds (not the current song: the fixture's engine has no such samplers)
      await ev(() => {
        const s = window.__rig.store;
        const [, b, c] = s.get().songOrder;
        s.set(`songs.${b}.patch.slots.2`, { instrument: { type: 'sampler', id: 'user:sk-demo-grand' }, gain: 0.8 });
        s.set(`songs.${c}.patch.slots.3`, { instrument: { type: 'sampler', id: 'user:sk-demo-grand' }, gain: 0.8 });
        s.set(`songs.${c}.patch.slots.2`, { instrument: { type: 'sampler', id: 'user:twin-a' }, gain: 0.8 });
      });
      await openSettings();
      const open = page.locator('[data-testid="del-open"]');
      await open.scrollIntoViewIfNeeded();
      assert.equal(await open.textContent(), 'Delete sounds…');
      assert.equal(await ev(() => document.querySelector('[data-testid="del-open"]')
        .closest('[role=tabpanel]')?.dataset.cat), 'samples');
      assert.equal(await page.isHidden(dlg), true, 'no panel until asked');
      assert.equal((await calls('deletableSamples')).length, 0, 'nothing is listed before the button is pressed');
      await open.click();
      await until(() => !!document.querySelector('[data-testid="del-list"]'));
      assert.equal((await calls('deletableSamples')).length, 1);
      assert.deepEqual(await rows(), [
        { id: 'user:sk-demo-grand', name: 'Demo Grand (Sunday Keys)', flag: '', checked: false, disabled: false },
        { id: 'user:sk-felt', name: 'Felt Piano (Sunday Keys)', flag: '', checked: false, disabled: false },
        { id: 'user:sk-gone', name: 'Old Upright (Sunday Keys)',
          flag: 'Its files are already gone: only its entry leaves the pack’s list.', checked: false, disabled: false },
        { id: 'user:twin-a', name: 'Twin A', flag: 'Goes with the whole pack “twins” (2 sounds).', checked: false,
          disabled: false },
        { id: 'user:twin-b', name: 'Twin B', flag: 'Goes with the whole pack “twins” (2 sounds).', checked: false,
          disabled: false },
        { id: 'user:yamaha-grand-piano', name: 'Yamaha Grand Piano (Logic)', flag: '', checked: false,
          disabled: false },
        { id: 'user:linked', name: 'Linked Pad', flag: 'Can’t be deleted here: the pack folder is a link.',
          checked: false, disabled: true },
      ]);
      // no built-in sound is ever offered
      assert.equal(await ev(() => [...document.querySelectorAll('.st-del-row')].every((r) => r.dataset.id
        .startsWith('user:'))), true);
      assert.equal(await page.isDisabled('[data-testid="del-next"]'), true, 'nothing ticked: Delete… is off');
      assert.equal(await text('[data-testid="del-summary"]'), 'Tick the sounds you want to delete.');
    });

  await T('Delete sounds: pack mates tick together; search narrows; one sound inside a pack ticks alone', async () => {
    await pick('user:twin-a');
    let r = await rows();
    assert.deepEqual(r.filter((x) => x.checked).map((x) => x.id), ['user:twin-a', 'user:twin-b']);
    await pick('user:twin-b');
    r = await rows();
    assert.deepEqual(r.filter((x) => x.checked).map((x) => x.id), []);
    await page.fill('[data-testid="del-filter"]', 'grand');
    await until(() => document.querySelectorAll('.st-del-row').length === 2);
    await pick('user:sk-demo-grand');
    await page.fill('[data-testid="del-filter"]', '');
    await until(() => document.querySelectorAll('.st-del-row').length === 7);
    r = await rows();
    assert.deepEqual(r.filter((x) => x.checked).map((x) => x.id), ['user:sk-demo-grand'], 'its pack mate stays');
    assert.equal(await text('[data-testid="del-summary"]'), '1 sound ticked.');
    assert.equal(await page.isDisabled('[data-testid="del-next"]'), false);
  });

  await T('Delete sounds: the confirm step names the songs using each sound; Back keeps the ticks; Esc closes the '
    + 'panel only', async () => {
    await pick('user:yamaha-grand-piano');
    await pick('user:twin-a');
    await page.click('[data-testid="del-next"]');
    await until(() => !!document.querySelector('[data-testid="del-ask"]'));
    assert.equal(await text('[data-testid="del-ask"]'), 'Move 4 sounds to the Trash?');
    const names = await ev(() => window.__rig.store.get().songOrder.slice(1, 3)
      .map((id) => window.__rig.store.get().songs[id].name));
    assert.equal(await text('[data-testid="del-used-user:sk-demo-grand"]'),
      `Used in “${names[0]}” and “${names[1]}”.`);
    assert.equal(await text('[data-testid="del-used-user:twin-a"]'), `Used in “${names[1]}”.`);
    assert.equal(await text('[data-testid="del-used-user:twin-b"]'), 'Not used in any song.');
    assert.equal(await text('[data-testid="del-used-user:yamaha-grand-piano"]'), 'Not used in any song.');
    assert.equal(await text('[data-testid="del-warn"]'), '2 sounds are used in songs. Those songs aren’t changed: '
      + 'their slots show “(not available)” until you pick another sound.');
    assert.equal(await text('[data-testid="del-packs"]'), 'Also removes the pack folders '
      + '“yamaha-grand-piano”, “twins”.');
    assert.equal((await calls('trashUserSamples')).length, 0, 'nothing deleted before Move to Trash');
    await ev(() => document.activeElement?.blur?.());
    await page.locator('.st-del-card').screenshot({ path: path.join(SHOTS, 'mac-delete-sounds-confirm.png') });
    // Esc on the confirm step goes back to the list (the ticks kept), a second Esc closes the panel, not Settings
    await page.keyboard.press('Escape');
    await until(() => !!document.querySelector('[data-testid="del-list"]'));
    assert.equal((await rows()).filter((x) => x.checked).length, 4);
    await page.click('[data-testid="del-next"]');
    await until(() => !!document.querySelector('[data-testid="del-ask"]'));
    await page.click('[data-testid="del-back"]');
    await until(() => !!document.querySelector('[data-testid="del-list"]'));
    await page.keyboard.press('Escape');
    await until((s) => document.querySelector(s).hidden, dlg);
    assert.equal(await ev(() => window.__rig.views.settings.isOpen), true, 'Settings stays open');
    assert.equal(await ev(() => document.documentElement.hasAttribute('data-gb-import')), false);
    assert.equal((await calls('trashUserSamples')).length, 0);
  });

  await T('Delete sounds: Move to Trash sends ids only, then Rescans; the list refreshes; songs are not edited',
    async () => {
      const before = await ev(() => JSON.stringify(window.__rig.store.get().songs));
      const rescans = (await calls('rescanUserSamples')).length;
      await page.click('[data-testid="del-open"]');
      await until(() => !!document.querySelector('[data-testid="del-list"]'));
      assert.equal((await rows()).filter((x) => x.checked).length, 0, 'a new opening starts with nothing ticked');
      await pick('user:sk-demo-grand');
      await pick('user:twin-b');
      await page.click('[data-testid="del-next"]');
      await page.click('[data-testid="del-confirm"]');
      await until(() => !!document.querySelector('[data-testid="del-working"]')
        || !!document.querySelector('[data-testid="del-result"]'));
      await until(() => !!document.querySelector('[data-testid="del-result"]'));
      assert.deepEqual(await calls('trashUserSamples'),
        [['user:sk-demo-grand', 'user:twin-a', 'user:twin-b']], 'the ids, never a path');
      await until((n) => window.__fake.calls.filter((c) => c[0] === 'rescanUserSamples').length > n, rescans);
      assert.equal(await text('[data-testid="del-result"]'), 'Moved 3 sounds to the Trash.');
      assert.deepEqual((await rows()).map((x) => x.id), ['user:sk-felt', 'user:sk-gone', 'user:yamaha-grand-piano',
        'user:linked']);
      assert.equal(await ev(() => JSON.stringify(window.__rig.store.get().songs)), before,
        'songs keep the deleted ids (they show “(not available)” until changed)');
      assert.ok(await ev(() => [...document.querySelectorAll('#toasts .toast')].some((t) => t.textContent
        === 'Moved 3 sounds to the Trash.')));
    });

  await T('Delete sounds: a sound whose files are gone leaves only the list; Song bank songs count in “Used in”',
    async () => {
      // two Song bank songs (not in the library) on the sound (controller.bankSongs, skeptic N5)
      await ev(() => {
        const c = window.__rig.controller;
        window.__fake.bankSongsWas = c.bankSongs;
        const song = (name) => ({ name, patch: { slots: [null, { instrument: { type: 'sampler', id: 'user:sk-gone' },
          gain: 0.8 }] } });
        c.bankSongs = () => [{ packId: 'bank:a.json', pack: 'bank', name: 'Bank A', song: song('Bank A') },
          { packId: 'bank:b.json', pack: 'bank', name: 'Bank B', song: song('Bank B') }];
      });
      await pick('user:sk-gone');
      await page.click('[data-testid="del-next"]');
      await until(() => !!document.querySelector('[data-testid="del-ask"]'));
      assert.equal(await text('[data-testid="del-used-user:sk-gone"]'),
        'Used in 2 Song bank songs (not in your library).');
      assert.equal(await text('[data-testid="del-warn"]'), '1 sound is used in songs. Those songs aren’t changed: '
        + 'their slots show “(not available)” until you pick another sound.');
      await page.click('[data-testid="del-confirm"]');
      await until(() => /already gone/.test(document.querySelector('[data-testid="del-result"]')?.textContent || ''));
      assert.equal(await text('[data-testid="del-result"]'),
        'Removed 1 sound whose files were already gone from the list.');
      assert.deepEqual((await calls('trashUserSamples')).at(-1), ['user:sk-gone']);
      assert.deepEqual((await rows()).map((x) => x.id), ['user:sk-felt', 'user:yamaha-grand-piano', 'user:linked']);
      await ev(() => {
        window.__rig.controller.bankSongs = window.__fake.bankSongsWas;
      });
    });

  await T('Delete sounds: focus goes into the panel and stays on the same control across redraws; Tab stays inside',
    async () => {
      const at = () => ev(() => document.activeElement?.dataset?.testid || document.activeElement?.className || '');
      await page.keyboard.press('Escape');
      await until((s) => document.querySelector(s).hidden, dlg);
      assert.equal(await at(), 'del-open', 'closing gives focus back to the button');
      // the list answers late: focus waits on Close meanwhile, then moves to the search box
      await ev(() => {
        window.__fake.delDelay = 400;
      });
      await page.keyboard.press('Enter');
      await until(() => !!document.querySelector('[data-testid="del-loading"]'));
      assert.equal(await at(), 'del-close');
      await until(() => !!document.querySelector('[data-testid="del-list"]'));
      await ev(() => {
        window.__fake.delDelay = 0;
      });
      await until(() => document.activeElement?.dataset?.testid === 'del-filter');
      // Space on a checkbox: ticked, and focus stays on it although the list is drawn again
      await page.focus('[data-testid="del-pick-user:sk-felt"]');
      await page.keyboard.press('Space');
      await until(() => document.querySelector('[data-testid="del-summary"]').textContent === '1 sound ticked.');
      assert.equal(await at(), 'del-pick-user:sk-felt');
      // Tab wraps inside the card both ways (Cancel is the last control, Close the first)
      await page.focus('[data-testid="del-cancel"]');
      await page.keyboard.press('Tab');
      assert.equal(await at(), 'del-close');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await at(), 'del-cancel');
      // Delete… → the confirm step on Back; Back → Delete… again; Esc on the confirm step → Delete…
      await page.focus('[data-testid="del-next"]');
      await page.keyboard.press('Enter');
      await until(() => !!document.querySelector('[data-testid="del-ask"]'));
      assert.equal(await at(), 'del-back');
      await page.keyboard.press('Enter');
      await until(() => !!document.querySelector('[data-testid="del-list"]'));
      assert.equal(await at(), 'del-next');
      await page.keyboard.press('Enter');
      await until(() => !!document.querySelector('[data-testid="del-ask"]'));
      await page.keyboard.press('Escape');
      await until(() => !!document.querySelector('[data-testid="del-list"]'));
      assert.equal(await at(), 'del-next');
      // untick: focus stays; nothing ticked leaves Delete… off, so the search box is next
      await page.focus('[data-testid="del-pick-user:sk-felt"]');
      await page.keyboard.press('Space');
      await until(() => document.querySelector('[data-testid="del-summary"]').textContent
        === 'Tick the sounds you want to delete.');
      assert.equal(await at(), 'del-pick-user:sk-felt');
      assert.equal((await calls('trashUserSamples')).length, 2, 'the keyboard deleted nothing');
    });

  await T('Delete sounds: a refused sound says why and stays in the list', async () => {
    await ev(() => {
      window.__fake.delRefuse = { 'user:sk-felt': 'its files are not in a folder of their own' };
    });
    await pick('user:sk-felt');
    await page.click('[data-testid="del-next"]');
    await page.click('[data-testid="del-confirm"]');
    await until(() => /could not be deleted/.test(document.querySelector('[data-testid="del-result"]')?.textContent
      || ''));
    assert.equal(await text('[data-testid="del-result"]'), '1 sound could not be deleted.');
    assert.equal(await text('.st-del-refused'),
      'Felt Piano (Sunday Keys): its files are not in a folder of their own.');
    assert.ok((await rows()).some((x) => x.id === 'user:sk-felt'));
    await page.click('[data-testid="del-cancel"]');
    await until((s) => document.querySelector(s).hidden, dlg);
  });

  await T('Delete sounds (N6): in a pack that mixes both kinds, a shared sound doesn’t stay ticked without its pack',
    async () => {
      await ev(() => {
        window.__fake.del = { instruments: [['solo', true], ['duo-a', false], ['duo-b', false]].map(([id, alone]) => ({
          id: `user:${id}`, name: id, pack: 'mix', alone, blocked: null })),
        packs: [{ slug: 'mix', count: 3, entries: 3, whole: true, blocked: null }] };
      });
      await page.click('[data-testid="del-open"]');
      await until(() => document.querySelectorAll('.st-del-row').length === 3);
      const ticked = async () => (await rows()).filter((x) => x.checked).map((x) => x.id);
      await pick('user:duo-a');
      assert.deepEqual(await ticked(), ['user:solo', 'user:duo-a', 'user:duo-b'], 'it goes with the whole pack');
      await pick('user:solo');
      assert.deepEqual(await ticked(), [], 'the pack isn’t whole any more');
      await pick('user:solo');
      assert.deepEqual(await ticked(), ['user:solo'], 'alone it goes alone');
      await page.click('[data-testid="del-cancel"]');
      await until((s) => document.querySelector(s).hidden, dlg);
      await closeSettings();
    });
}
