// AUHOST (2.7, D90): what the v6 views show of an Audio Unit place: one sentence and the button for its own window, on
// Edit's Sound page; why its strip is silent, on Perform. The rules are shared/audio-units.js's.
import { h, setText } from '../edit/lib.js';
import { isAu, auSentence } from '../../shared/audio-units.js';

const status = (controller, i) => (controller?.audioUnits ? controller.audioUnits.status(i) : { here: false, on: false });

/** 'au:<id>' from the chooser as a song stores it, or null for any other sound. */
export function pickedRef(controller, value) {
  return String(value).startsWith('au:') && controller?.audioUnits ? controller.audioUnits.ref(value) : null;
}

/** Why the place `i` is silent ('' = it isn't, or it is no Audio Unit, or it is still loading). */
export function auSilentNote(controller, slot, i) {
  // (a phone's controller has no audioUnits: the Mac plays it, and the phone can't tell how it is doing)
  if (!slot || !isAu(slot.instrument) || !controller?.audioUnits) return '';
  const say = auSentence(slot.instrument, status(controller, i));
  return say.tone === 'bad' && !say.window ? say.text : '';
}

/**
 * @param {{controller:object, place:() => number, slot:() => object|null, openSettings?:Function}} o
 * @returns {{el:HTMLElement, destroy():void}}
 */
export function auPanel(o) {
  const text = h('p.v6e-hint.v6e-au-say', { role: 'status', 'data-testid': 'v6e-au-say' });
  const open = h('button.btn.v6e-au-open', { type: 'button', text: 'Open its window', 'data-testid': 'v6e-au-open' });
  const retry = h('button.btn.v6e-au-retry', { type: 'button', text: 'Try again', 'data-testid': 'v6e-au-retry' });
  const settings = h('button.btn.v6e-au-settings', { type: 'button', text: 'Open Settings', 'data-testid': 'v6e-au-settings' });
  const el = h('div.v6e-au', { 'data-testid': 'v6e-au' }, text, h('div.v6e-row', {}, open, retry, settings));
  const render = () => {
    const slot = o.slot();
    if (!slot || !isAu(slot.instrument)) return;
    const say = auSentence(slot.instrument, status(o.controller, o.place()));
    setText(text, say.text);
    el.dataset.tone = say.tone;
    open.hidden = !say.window;
    retry.hidden = !say.retry;
    settings.hidden = !say.settings || typeof o.openSettings !== 'function';
  };
  open.addEventListener('click', () => o.controller.audioUnits.openWindow(o.place(), o.slot()?.instrument.name));
  retry.addEventListener('click', () => o.controller.audioUnits.retry());
  settings.addEventListener('click', () => o.openSettings({ section: 'audio-units' }));
  render();
  o.controller?.addEventListener?.('audio-units', render);
  return { el, destroy: () => o.controller?.removeEventListener?.('audio-units', render) };
}
