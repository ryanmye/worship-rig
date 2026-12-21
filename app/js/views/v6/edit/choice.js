// UI-26 (DESIGN-E): one control for a small choice in the v6 Edit. Five options or fewer are segmented buttons (all of
// them in sight, one tap, 44 px on the iPad, where a native dropdown opens the system picker and looks untappable);
// a longer list stays a dropdown. Narrow panes: the buttons wrap onto a second row instead of turning back into a
// dropdown (styles-v6-edit.css .v6e-choice), so what a control looks like never depends on the window's width.
import { h } from '../../edit/lib.js';

/** The most options a choice shows as segmented buttons (Ryan's pick in the UI review, UI-26 option a). */
export const SEG_MAX = 5;

/**
 * A labelled choice: segmented buttons for ≤ SEG_MAX options, else the components' <select>.
 * @param {object} C  the components (ctx.C: segmented, select)
 * @param {{label:string, options:Array<{value:*, label:string, title?:string}>, onChange:(v:*) => void,
 *   testid?:string, className?:string}} o
 * @returns {{el:HTMLElement, set(v:*):void, get():*, setDisabled(b:boolean):void, setOptions(opts:Array):void,
 *   destroy():void, seg:boolean}}
 */
export function choice(C, o) {
  const seg = o.options.length <= SEG_MAX;
  if (!seg) {
    const c = C.select({ label: o.label, options: o.options, onChange: o.onChange });
    c.el.classList.add('v6e-choice', 'v6e-msel');
    if (o.className) c.el.classList.add(o.className);
    if (o.testid) c.el.dataset.testid = o.testid;
    return Object.assign(c, { seg: false });
  }
  const s = C.segmented({ label: o.label, options: o.options, onChange: o.onChange, className: 'v6e-seg' });
  const el = h('div.v6e-choice.is-seg', {}, h('span.v6e-choice-cap', { text: o.label }), s.el);
  if (o.className) el.classList.add(o.className);
  if (o.testid) el.dataset.testid = o.testid;
  return {
    el,
    seg: true,
    set: (v) => s.set(v),
    get: () => s.get(),
    setDisabled: (b) => s.setDisabled(b),
    setOptions: (opts) => s.setOptions(opts),
    destroy() {
      s.destroy();
      el.remove();
    },
  };
}
