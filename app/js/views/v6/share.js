// SHARE (Rig 2.13, D110): the two dialogs of a shared setlist, over whatever view is on (Perform's set list, Edit, Settings, a
// file dropped or opened): "Share setlist" (what goes along, what stays here; the Mac's share sheet, or Save as) and what a
// received file brings (its songs, which of them are here, the sounds that aren't and what plays instead). The writing is
// share-setlist.js's. Nothing happens to the library before Add.
import { h } from '../components/util.js';
import { keyName } from '../../shared/music.js';
import { button } from './lib.js';
import { modalDialog } from './dialogs.js';
import { download, afterSave } from '../edit/lib.js';

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** A dialog of its own over the whole window: it stays through a song change and opens over any view (CHECK's too). */
export function layerDialog(ctx, o) {
  const host = h('div.v6.v6-share');
  (document.querySelector('.rf') || document.body).append(host); // the phone's: under its header, so under its PANIC
  return modalDialog({ store: ctx.store, host }, { ...o, stays: true, onClose: () => host.remove() });
}

/**
 * "Share “Sunday”".
 * @param {object} ctx  the app ctx (store, share, toast, rig)
 * @param {string} setlistId
 */
export function shareDialog(ctx, setlistId) {
  const { store, share, toast, rig } = ctx;
  const sl = store.get().setlists[setlistId];
  if (!sl || !sl.songIds.length) return null;
  const canShare = typeof rig?.shareText === 'function';
  return layerDialog(ctx, {
    label: `Share “${sl.name}”`, testid: 'v6-share',
    build: (body, pd, close) => {
      const withWords = share.hasWords(setlistId);
      const words = h('input', { type: 'checkbox', checked: true, 'data-testid': 'v6-share-words' });
      const behind = share.behind(setlistId);
      const list = h('ul.v6-share-list', { 'data-testid': 'v6-share-behind' },
        h('li', { text: 'Recordings, My Samples, the pads folder' }),
        h('li', { text: 'MIDI and audio devices, plugins’ own settings' }));
      if (behind.sounds.length) {
        list.append(h('li', {}, h('b', { text: behind.sounds.map((s) => s.name).join(', ') }),
          ': only the names go along. Where one is missing, a sound of Rig’s plays.'));
      }
      if (behind.pads) list.append(h('li', { text: 'Your drone pads. Rig’s own drone plays instead.' }));
      const cancel = button(pd, '', 'Cancel', { 'data-testid': 'v6-share-cancel' });
      const save = button(pd, canShare ? '' : '.plate', 'Save as…', { 'data-testid': 'v6-share-save' });
      const go = canShare ? button(pd, '.plate', 'Share…', { 'data-testid': 'v6-share-go' }) : null;
      const file = () => {
        const f = share.file(setlistId, { words: !withWords || words.checked });
        if (!f) toast('There is nothing in this setlist.', 'warn');
        return f;
      };
      pd.listen(cancel, 'click', close);
      pd.listen(save, 'click', () => {
        const f = file();
        if (f) afterSave(download(f.name, f.text), () => toast(`Saved “${f.name}”.`, 'ok'));
        close();
      });
      if (go) pd.listen(go, 'click', async () => {
        const f = file();
        if (!f) return;
        const b = go.getBoundingClientRect();
        go.disabled = true;
        const r = await rig.shareText(f.name, f.text, { x: b.left, y: b.top, width: b.width, height: b.height });
        go.disabled = false;
        if (r?.shared) close();
        else if (r?.error) toast('Sharing didn’t open. Use Save as… instead.', 'warn');
      });
      body.append(h('h2.v6-share-h', { text: `Share “${sl.name}”` }),
        h('p.v6-pop-p', { text: `${many(sl.songIds.length, 'song')} in this order, with the keys of this set. Worship Rig opens the file.` }),
        ...(withWords ? [h('label.v6-share-words', {}, words, h('span', { text: 'With notes and chord charts' }))] : []),
        h('div.v6-cap', { text: 'Stays here' }), list,
        h('div.v6-dlg-btns', {}, cancel, save, go));
      return go || save;
    },
  });
}

const HOW = { yours: 'you have it', new: 'new' };

/**
 * What a received file brings.
 * @param {object} ctx  the app ctx
 * @param {string} text the file
 */
export function receiveDialog(ctx, text) {
  const { store, share, toast } = ctx;
  if (store.get().settings.performLock) {
    toast('Perform lock is on. Unlock to add a setlist.', 'warn');
    return null;
  }
  const r = share.look(text);
  if (!r.ok) {
    toast(r.error, 'error');
    return null;
  }
  const { doc, plan } = r;
  return layerDialog(ctx, {
    label: `Setlist “${plan.name}”`, testid: 'v6-receive', className: 'v6-receive',
    build: (body, pd, close) => {
      const fresh = plan.songs.filter((s) => s.how !== 'yours').length;
      const rows = h('ol.v6-recv-songs', { 'data-testid': 'v6-receive-songs' }, ...plan.places.map((p) => {
        const s = plan.songs[p.song];
        return h('li', { class: p.skipped ? 'skipped' : '', 'data-how': s.how },
          h('b', { text: s.song.name }), h('span.k', { text: keyName(p.hearIn, p.minor) }),
          h('small', { text: s.how === 'beside' ? `not like yours: added as “${s.as}”` : HOW[s.how] }));
      }));
      const more = [];
      if (plan.missing.length || plan.pads) {
        more.push(h('div.v6-cap', { text: 'Not on this computer' }), h('ul.v6-recv-missing', { 'data-testid': 'v6-receive-missing' },
          ...plan.missing.map((m) => h('li', {}, h('b', { text: m.name }), h('span', { text: ` ${many(m.songs, 'song')}` }),
            h('small', { text: `${m.by.name} plays instead` }))),
          ...(plan.pads ? [h('li', {}, h('b', { text: 'Drone pads' }), h('small', { text: 'Rig’s own drone plays instead' }))] : [])));
        if (plan.missing.length) {
          more.push(h('p.v6-pop-p', { text: 'Add these sounds later, and the songs use them again by themselves.' }));
        }
      }
      const cancel = button(pd, '', plan.already ? 'Close' : 'Cancel', { 'data-testid': 'v6-receive-cancel' });
      const add = plan.already ? null : button(pd, '', 'Add', { 'data-testid': 'v6-receive-add' });
      const open = button(pd, '.plate', plan.already ? 'Open it' : 'Add and open', { 'data-testid': 'v6-receive-open' });
      const put = (now) => {
        close();
        const x = share.add(doc, { open: now });
        if (!x.ok) return void toast(x.error, 'error');
        toast(`Added “${x.name}”${x.added ? ` with ${many(x.added, 'new song')}` : ''}.`, 'ok', { ms: 20000,
          action: { label: 'Undo', run: () => share.undo() && toast(`“${x.name}” is gone again.`) } });
      };
      pd.listen(cancel, 'click', close);
      if (add) pd.listen(add, 'click', () => put(false));
      pd.listen(open, 'click', () => {
        if (!plan.already) return put(true);
        close();
        store.setCurrentSetlist(plan.already);
      });
      const say = plan.already ? 'You already have this setlist.'
        : `${many(plan.places.length, 'song')}, ${fresh ? `${fresh} of them new here` : 'all of them here already'}. Nothing of yours is changed.`;
      body.append(h('h2.v6-share-h', { text: plan.name }), h('p.v6-pop-p', { 'data-testid': 'v6-receive-say', text: say }),
        h('div.v6-recv-body', {}, rows, ...more), h('div.v6-dlg-btns', {}, cancel, add, open));
      return add || open;
    },
  });
}
