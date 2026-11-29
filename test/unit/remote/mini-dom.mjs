// A very small DOM for node tests of views that build their elements through injected helpers (h, btn, row, toggle),
// such as views/settings-remote.js. Only what those views touch: elements with attributes, dataset, classList,
// hidden / disabled, textContent, children, click listeners, focus. Not a browser: the Playwright suites cover the
// real one.

const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class Text {
  constructor(s) {
    this.data = String(s);
  }
  get textContent() {
    return this.data;
  }
}

/** An element. */
export class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.dataset = {};
    this.style = { setProperty: (k, v) => (this.style[k] = v) };
    this.childNodes = [];
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.parent = null;
    const cls = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => cls.add(x)),
      remove: (...c) => c.forEach((x) => cls.delete(x)),
      toggle: (c, on) => ((on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)),
      contains: (c) => cls.has(c),
    };
  }
  get children() {
    return this.childNodes.filter((n) => n instanceof El);
  }
  get parentNode() {
    return this.parent;
  }
  get isConnected() {
    return !!this.parent;
  }
  set className(v) {
    String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  /** Out of its parent. */
  remove() {
    if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((n) => n !== this);
    this.parent = null;
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) {
    return this.attrs.has(k);
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  append(...nodes) {
    for (const n of nodes) {
      const node = n instanceof El || n instanceof Text ? n : new Text(n);
      if (node instanceof El) {
        if (node.parent) node.remove(); // moved, as the DOM does
        node.parent = this;
      }
      this.childNodes.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const n of this.childNodes) if (n instanceof El) n.parent = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join('');
  }
  set textContent(s) {
    this.childNodes = [new Text(s)];
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
  }
  /** A click as a person makes it: nothing on a disabled button. */
  click() {
    if (this.disabled) return false;
    for (const fn of this.listeners.click || []) fn({ type: 'click', target: this });
    return true;
  }
  focus() {
    El.focused = this;
  }
  scrollIntoView() {}
  getContext() {
    return null;
  }
  /** Every descendant element, depth first. */
  all() {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  /** `[data-testid="x"]` (with `i` / `^=`), or `button:not([disabled])`. */
  querySelectorAll(sel) {
    const m = /^\[data-testid(\^?)="([^"]+)"\]$/.exec(sel);
    if (m) {
      return this.all().filter((e) => (m[1] ? (e.dataset.testid || '').startsWith(m[2]) : e.dataset.testid === m[2]));
    }
    if (sel === 'button:not([disabled])') return this.all().filter((e) => e.tagName === 'BUTTON' && !e.disabled);
    throw new Error(`mini-dom: unsupported selector ${sel}`);
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  /** Shown: neither it nor an ancestor is hidden. */
  get visible() {
    for (let e = this; e; e = e.parent) if (e.hidden) return false;
    return true;
  }
}

/**
 * settings.js's helpers over the mini DOM (h as components/util.js builds elements; btn / row / toggle as
 * settings.js and components/buttons.js).
 */
export function helpers() {
  const h = (tag, attrs = {}, ...children) => {
    const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(tag) || [];
    const el = new El(m[1] || 'div');
    for (const part of (m[2] || '').match(/[.#][\w-]+/g) || []) {
      if (part[0] === '.') el.classList.add(part.slice(1));
      else el.id = part.slice(1);
    }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach((c) => el.classList.add(c));
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'on') for (const [t, fn] of Object.entries(v)) el.addEventListener(t, fn);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  };
  const btn = (text, on, attrs = {}) => h('button', { type: 'button', ...attrs, on: { click: on } }, text);
  const row = (label, control, hint) => h('div.st-row', {}, h('span', { text: label }), control,
    hint ? h('p', { text: hint }) : null);
  const toggle = (o) => {
    let on = false;
    const el = h('button.toggle', { type: 'button' }, o.label);
    el.addEventListener('click', () => {
      on = !on;
      el.setAttribute('aria-pressed', String(on));
      o.onChange(on);
    });
    return {
      el,
      set(v) {
        on = !!v;
        el.setAttribute('aria-pressed', String(on));
      },
      setDisabled(b) {
        el.disabled = !!b;
      },
      destroy() {},
    };
  };
  return { h, btn, row, toggle };
}
