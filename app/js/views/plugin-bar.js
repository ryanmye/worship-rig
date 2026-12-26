// The bar of a plugin that is being got or put in place (Settings › Plugins, and Sounds & Samples › More sounds): a line, the
// bar and, while it downloads, Cancel. A download shows how far it is; unpacking, checking and installing have no number, so
// that bar moves (styles-settings.css .st-pl-busy; still under Reduce Motion).
import { h, setText } from './components/util.js';
import { isBusy } from '../shared/plugin-update.js';

/** One sweep of the moving bar (ms), as in the style sheet. */
const SWEEP_MS = 1600;

/**
 * @param {{btn:Function, testid:string, cancelId?:string, onCancel:() => void}} o  btn: settings.js's button
 * @returns {{el:HTMLElement, draw(w:object|null|undefined, text?:string):void}} w: a RigPluginWork.view; null: something is
 *   done, the host doesn't say what; undefined: nothing (hidden)
 */
export function pluginBar(o) {
  const line = h('span.st-pl-bar-t');
  const bar = h('progress.st-update-progress', { 'aria-label': 'Download', max: '1' });
  const busy = h('span.st-pl-busy', { role: 'progressbar', 'aria-label': 'In progress' }, h('i'));
  const cancel = o.btn('Cancel', () => o.onCancel(), { 'data-testid': o.cancelId || 'pl-bar-cancel' });
  const el = h('div.st-pl-bar', { 'data-testid': o.testid, hidden: true }, line, bar, busy, cancel);
  return {
    el,
    draw(w, text = '') {
      el.hidden = w === undefined;
      if (el.hidden) return;
      setText(line, text);
      const still = isBusy(w);
      bar.hidden = still;
      busy.hidden = !still;
      if (still) busy.firstChild.style.animationDelay = `-${Date.now() % SWEEP_MS}ms`; // a redraw doesn't start it over
      else bar.value = Math.min(1, w.got / w.total);
      cancel.hidden = !w || w.step !== 'downloading';
    },
  };
}
