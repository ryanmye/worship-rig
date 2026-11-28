// REMOTE-FULL §4.8 (R5; §9 step 2): the shared Revert baseline. On the Mac, main.js's ctx.macBaseline is the mounted
// v6 Perform's Revert snapshot, and remote-host (createRemoteHost({baseline})) advertises exactly that one as
// ctl.baseline {id, rev}, answers `get baseline` with it and runs `act revert` through it. On the remote, a v6 Perform
// given ctx.baseline counts its changes against that baseline and sends Revert to it. Run from run.mjs (v6 on).

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, settled, song, assert}
 */
export async function baselineTests(x) {
  const { T, ev, until, settled, song, assert } = x;

  await T('R5: ctx.macBaseline is the v6 Perform’s Revert snapshot; remote-host advertises it (ctl.baseline), '
    + 'answers get baseline with it and reverts through it', async () => {
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
    await settled();
    const sid = (await song()).id;
    const r = await ev(async (sid) => {
      const { store, controller, engine, ctx, views } = window.__rig;
      const { createRemoteHost } = await import('/js/remote-host.js');
      const replies = [];
      const host = createRemoteHost({
        store, controller, engine, publish: () => {}, reply: (d, j) => replies.push(JSON.parse(j)),
        tierOf: () => 'trusted', baseline: ctx.macBaseline,
      });
      window.__baseHost = host;
      window.__baseReplies = replies;
      const b = ctx.macBaseline.get();
      const ctl0 = host.snapshot().ctl.baseline;
      const path = `songs.${sid}.patch.fx.reverb.returnGain`;
      const was = store.getSong(sid).patch.fx.reverb.returnGain;
      const now = was > 0.5 ? 0.2 : 0.8;
      store.set(path, now);
      await new Promise((res) => setTimeout(res, 50));
      const ctl1 = host.snapshot().ctl.baseline;
      await host.receive({ device: 'd1', tier: 'trusted', name: 'Phone' }, { t: 'get', id: 'g1', what: 'baseline' });
      const got = replies.find((m) => m.id === 'g1');
      return {
        sameObj: b && b.song === views.perform.savedSnapshot, id: b && b.id, ctl0, ctl1, was, now,
        changed: views.perform.changedPaths.includes('patch.fx.reverb'),
        gotOk: got && got.ok, gotId: got && got.ret && got.ret.id,
        gotGain: got && got.ret && got.ret.song && got.ret.song.patch.fx.reverb.returnGain,
      };
    }, sid);
    try {
      assert.ok(r.sameObj, 'macBaseline.get().song is the Perform’s savedSnapshot');
      assert.equal(r.id, sid);
      assert.equal(r.ctl0.id, sid, 'ctl.baseline names the current song');
      assert.deepEqual(r.ctl1, r.ctl0, 'an edit is no new baseline (same id and rev)');
      assert.ok(r.changed, 'the edit counts as a change on the Mac');
      assert.deepEqual([r.gotOk, r.gotId, r.gotGain], [true, sid, r.was], 'get baseline: the snapshot’s song');
      // Revert from a remote: through macBaseline.revert → the v6 Perform's Revert
      const rev = await ev(async () => {
        const host = window.__baseHost;
        await host.receive({ device: 'd1', tier: 'trusted', name: 'Phone' }, { t: 'act', id: 'r1', fn: 'revert' });
        return window.__baseReplies.find((m) => m.id === 'r1');
      });
      assert.equal(rev.ok, true, JSON.stringify(rev));
      await until((a) => window.__rig.store.getSong(a.sid).patch.fx.reverb.returnGain === a.was, { sid, was: r.was });
      // Edit → Perform takes a new snapshot (as on the Mac today): the rev moves, the id stays
      await ev(() => window.__rig.ctx.setView('edit'));
      await until(() => document.body.dataset.view === 'edit');
      await ev(() => window.__rig.ctx.setView('perform'));
      await until(() => document.body.dataset.view === 'perform');
      await settled();
      const ctl2 = await ev(() => window.__baseHost.snapshot().ctl.baseline);
      assert.equal(ctl2.id, sid);
      assert.ok(ctl2.rev > r.ctl0.rev, `rev moved (${r.ctl0.rev} → ${ctl2.rev})`);
    } finally {
      await ev(({ sid, was }) => {
        window.__rig.store.set(`songs.${sid}.patch.fx.reverb.returnGain`, was);
        window.__baseHost?.dispose();
        delete window.__baseHost;
        delete window.__baseReplies;
      }, { sid, was: r.was });
    }
  });

  await T('R5: a v6 Perform given ctx.baseline (the remote) counts changes against it, follows its changes and sends '
    + 'Revert to it', async () => {
    await settled();
    const r = await ev(async () => {
      const { ctx, store } = window.__rig;
      const { mountPerformV6 } = await import('/js/views/v6/perform.js');
      const cur = store.currentSong();
      const clone = (o) => JSON.parse(JSON.stringify(o));
      const other = clone(cur);
      other.patch.fx.reverb.returnGain = cur.patch.fx.reverb.returnGain > 0.5 ? 0.11 : 0.93;
      let base = { id: cur.id, song: other };
      const subs = new Set();
      let reverts = 0;
      let offs = 0;
      const baseline = {
        get: () => base,
        onChange(cb) {
          subs.add(cb);
          return () => {
            offs += 1;
            subs.delete(cb);
          };
        },
        revert() {
          reverts += 1;
        },
      };
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:-5000px;top:0;width:1280px;height:800px';
      document.body.append(box);
      const p = mountPerformV6(box, { ...ctx, baseline, carrySnapshot: null });
      const out = {};
      out.saved = p.savedSnapshot === other;
      out.changed = p.changedPaths.includes('patch.fx.reverb');
      out.revert = p.revert();
      out.reverts = reverts;
      // the Mac takes a new snapshot: the mirrored baseline moves, the view follows
      base = { id: cur.id, song: clone(cur) };
      for (const cb of subs) cb();
      out.saved2 = p.savedSnapshot === base.song;
      out.changed2 = p.changedPaths.length;
      p.destroy();
      box.remove();
      out.offs = offs;
      out.macStill = window.__rig.views.perform.savedSnapshot !== other;
      return out;
    });
    assert.deepEqual(r, {
      saved: true, changed: true, revert: true, reverts: 1, saved2: true, changed2: 0, offs: 1, macStill: true,
    });
  });

  await T('R5 on the H-v2 Perform (the Mac’s default): ctx.macBaseline follows its snapshot, onChange fires, and '
    + 'remote-host’s act revert reverts; with nothing to revert it acks failed', async () => {
    await ev((on) => window.__rig.setUiV6(on), false);
    await until(() => !window.__rig.views.v6);
    try {
      await ev(() => window.__rig.ctx.setView('perform'));
      await until(() => document.body.dataset.view === 'perform');
      await settled();
      const sid = (await song()).id;
      const r = await ev(async (sid) => {
        const { store, controller, engine, ctx, views } = window.__rig;
        const { createRemoteHost } = await import('/js/remote-host.js');
        const replies = [];
        let changes = 0;
        const off = ctx.macBaseline.onChange(() => changes++);
        const host = createRemoteHost({ store, controller, engine, publish: () => {},
          reply: (d, j) => replies.push(JSON.parse(j)), tierOf: () => 'trusted', baseline: ctx.macBaseline });
        const from = { device: 'd1', tier: 'trusted', name: 'Phone', session: 1 };
        const b0 = ctx.macBaseline.get();
        const out = { same: b0?.song === views.perform.savedSnapshot, id: b0?.id };
        const path = `songs.${sid}.patch.fx.reverb.returnGain`;
        const was = store.getSong(sid).patch.fx.reverb.returnGain;
        store.set(path, was > 0.5 ? 0.2 : 0.8);
        await host.receive(from, { t: 'act', id: 'r1', fn: 'revert' });
        out.ack = replies.find((m) => m.id === 'r1');
        out.back = store.getSong(sid).patch.fx.reverb.returnGain === was;
        // Edit → Perform: H-v2 takes a new snapshot and says so
        const before = changes;
        ctx.setView('edit');
        await new Promise((res) => setTimeout(res, 100));
        ctx.setView('perform');
        await new Promise((res) => setTimeout(res, 200));
        out.changed = changes > before;
        // a baseline for another song than the one shown: nothing to revert → failed, not a silent ok
        const real = ctx.macBaseline;
        const h2 = createRemoteHost({ store, controller, engine, publish: () => {},
          reply: (d, j) => replies.push(JSON.parse(j)), tierOf: () => 'trusted',
          baseline: { get: real.get, onChange: real.onChange, revert: () => false } });
        await h2.receive(from, { t: 'act', id: 'r2', fn: 'revert' });
        out.ack2 = replies.find((m) => m.id === 'r2');
        off();
        host.dispose();
        h2.dispose();
        return out;
      }, sid);
      assert.deepEqual([r.same, r.id], [true, sid]);
      assert.equal(r.ack.ok, true, JSON.stringify(r.ack));
      assert.equal(r.back, true, 'reverted on the H-v2 Perform');
      assert.equal(r.changed, true, 'H-v2 says when it takes a snapshot');
      assert.deepEqual([r.ack2.ok, r.ack2.error], [false, 'failed']);
      const plain = await ev(() => window.__rig.views.perform.revert());
      assert.equal(typeof plain, 'boolean');
    } finally {
      await ev((on) => window.__rig.setUiV6(on), true);
      await until(() => !!window.__rig.views.v6);
    }
  });
}
