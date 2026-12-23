// Worship Rig project page (SITE2): the small interactive parts. Plain JS, no libraries, no requests.
// The page is complete without it: every section is plain HTML, and the first tab, scene and file are shown in the
// markup. Audio starts only from a click or key press on the drone demo (browsers' autoplay rule, and good manners).
'use strict';

(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  // ------------------------------------------------------------------------------------------ bar + reveal
  const nav = $('.nav');
  const onScroll = () => nav && nav.classList.toggle('scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const reveals = $$('.reveal');
  if (reduced.matches || !('IntersectionObserver' in window)) {
    reveals.forEach((el) => el.classList.add('in'));
  } else {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('in');
        io.unobserve(e.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    reveals.forEach((el) => io.observe(el));
  }

  // ------------------------------------------------------------------------------------------ drone demo
  // Root, fifth and octave (no third, as in the app), in one of three sounds. Each is a few detuned oscillators
  // through a slowly moving lowpass into a synthesized room; a key change crossfades over ~1.2 s.
  const demo = $('#demo');
  if (demo) {
    const NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
    const keyEl = $('#demo-key');
    const stateEl = $('#demo-state');
    const live = $('#demo-live');
    const stopBtn = $('#demo-stop');
    let ac = null;
    let out = null;
    let voice = null;
    let pc = null;
    let sound = 'drone';
    const SOUNDS = {
      drone: { label: 'Drone', iv: [0, 7, 12], wave: 'sawtooth', det: [-7, 6], lp: 900, q: 0.4, rate: 0.09,
        depth: 380, attack: 1.4, level: 0.11 },
      warm: { label: 'Warm pad', iv: [-12, 0, 7, 12], wave: 'sawtooth', det: [-11, 0, 10], lp: 1300, q: 0.8,
        rate: 0.06, depth: 500, attack: 2.2, level: 0.075 },
      shimmer: { label: 'Shimmer pad', iv: [0, 7, 12, 19, 24], wave: 'triangle', det: [-6, 5], lp: 4200, q: 0.5,
        rate: 0.14, depth: 1400, attack: 2.6, level: 0.13 },
    };

    const room = (ctx) => { // a short decaying noise burst as an impulse response (no file to fetch)
      const len = Math.floor(ctx.sampleRate * 2.6);
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
      }
      const c = ctx.createConvolver();
      c.buffer = buf;
      return c;
    };
    const ensure = () => {
      if (ac) return ac;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      out = ac.createGain();
      out.gain.value = 0.9;
      const comp = ac.createDynamicsCompressor();
      const wet = ac.createGain();
      wet.gain.value = 0.55;
      const verb = room(ac);
      out.connect(comp);
      out.connect(verb);
      verb.connect(wet);
      wet.connect(comp);
      comp.connect(ac.destination);
      return ac;
    };
    const start = (k) => {
      const t = ac.currentTime;
      const base = 130.81 * Math.pow(2, (k > 6 ? k - 12 : k) / 12); // C3, folded so every key sits mid-range
      const S = SOUNDS[sound];
      const g = ac.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(S.level, t + S.attack);
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = S.lp;
      lp.Q.value = S.q;
      const lfo = ac.createOscillator();
      const depth = ac.createGain();
      lfo.frequency.value = S.rate;
      depth.gain.value = S.depth;
      lfo.connect(depth);
      depth.connect(lp.frequency);
      lp.connect(g);
      g.connect(out);
      const oscs = [lfo];
      for (const iv of S.iv) {
        for (const det of S.det) {
          const o = ac.createOscillator();
          const og = ac.createGain();
          o.type = iv < 0 ? 'sine' : S.wave;
          o.frequency.value = base * Math.pow(2, iv / 12);
          o.detune.value = det;
          og.gain.value = iv <= 0 ? 0.3 : iv === 7 ? 0.22 : iv === 12 ? 0.18 : 0.1;
          o.connect(og);
          og.connect(lp);
          o.start(t);
          oscs.push(o);
        }
      }
      lfo.start(t);
      return { g, oscs };
    };
    const release = (v, secs = 1.2) => {
      if (!v) return;
      const t = ac.currentTime;
      v.g.gain.cancelScheduledValues(t);
      v.g.gain.setValueAtTime(v.g.gain.value, t);
      v.g.gain.linearRampToValueAtTime(0, t + secs);
      for (const o of v.oscs) o.stop(t + secs + 0.1);
    };
    const show = () => {
      $$('.k', demo).forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.pc === pc)));
      demo.classList.toggle('on', pc !== null);
      stopBtn.disabled = pc === null;
      const what = SOUNDS[sound].label;
      if (pc !== null) keyEl.textContent = NAMES[pc];
      stateEl.textContent = pc === null ? 'Tap a key to start' : `Playing · ${what}`;
      live.textContent = pc === null ? 'Stopped' : `Playing ${NAMES[pc]} ${what}`;
    };
    const play = (k) => {
      if (!ensure()) return;
      if (ac.state === 'suspended') ac.resume();
      release(voice);
      voice = start(k);
      pc = k;
      show();
    };
    const stop = () => {
      release(voice, 1.6);
      voice = null;
      pc = null;
      show();
    };
    $('#demo-keys').addEventListener('click', (e) => {
      const b = e.target.closest('.k');
      if (!b) return;
      const k = +b.dataset.pc;
      if (k === pc) stop();
      else play(k);
    });
    stopBtn.addEventListener('click', stop);
    $$('[data-sound]', demo).forEach((b) => b.addEventListener('click', () => {
      sound = b.dataset.sound;
      $$('[data-sound]', demo).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      if (pc !== null) play(pc);
      else show();
    }));
    // leave nothing droning in a background tab
    document.addEventListener('visibilitychange', () => { if (document.hidden && pc !== null) stop(); });
  }

  // ------------------------------------------------------------------------------------------ tabs
  const tablist = $('[role="tablist"]');
  let onTab = () => {};
  if (tablist) {
    const tabs = $$('[role="tab"]', tablist);
    const select = (tab, focus) => {
      for (const t of tabs) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const p = document.getElementById(t.getAttribute('aria-controls'));
        p.hidden = !on;
        if (on) {
          p.classList.remove('enter');
          void p.offsetWidth; // restart the entrance
          p.classList.add('enter');
        }
      }
      if (focus) tab.focus();
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
      onTab(tab.id);
    };
    tablist.addEventListener('click', (e) => {
      const t = e.target.closest('[role="tab"]');
      if (t) select(t, false);
    });
    tablist.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (n === undefined) return;
      e.preventDefault();
      select(tabs[(n + tabs.length) % tabs.length], true);
    });
  }

  // ------------------------------------------------------------------------------------------ cue → go loop
  const cue = $('#cue-demo');
  if (cue) {
    const rows = $$('.ms-row', cue);
    const go = $('.ms-go', cue);
    const goName = $('.go-name', cue);
    const names = rows.map((r) => $('b', r).textContent);
    let playing = 0;
    let timer = null;
    const set = (i, cls, label) => {
      rows[i].className = `ms-row ${cls}`.trim();
      $('small', rows[i]).textContent = label;
    };
    const frames = [
      () => { // tap a song further down: it is cued, Go shows it
        const c = (playing + 2) % rows.length;
        set(c, 'cued', 'cued · ready');
        go.className = 'ms-go ready';
        go.firstElementChild.textContent = 'GO · ready';
        goName.textContent = names[c];
        return c;
      },
      (c) => { // Go pressed
        go.classList.add('press');
        return c;
      },
      (c) => { // the cued song plays
        set(playing, '', 'ready');
        set(c, 'playing', 'playing');
        playing = c;
        go.className = 'ms-go';
        go.firstElementChild.textContent = 'GO';
        goName.textContent = names[(playing + 1) % rows.length];
        return c;
      },
    ];
    let f = 0;
    let carry = null;
    const tick = () => {
      carry = frames[f](carry);
      f = (f + 1) % frames.length;
      timer = setTimeout(tick, f === 2 ? 700 : 2200);
    };
    const run = (on) => {
      clearTimeout(timer);
      timer = null;
      if (on && !reduced.matches) timer = setTimeout(tick, 1200);
    };
    if (reduced.matches) frames[0](); // a still: song 3 cued, Go ready
    const vis = new IntersectionObserver(([e]) => run(e.isIntersecting && !$('#p-cue').hidden));
    vis.observe(cue);
    onTab = (id) => run(id === 't-cue');
  }

  // ------------------------------------------------------------------------------------------ scenes
  const SCENES = [
    { v: [62, 34, 0, 20], cap: 'Verse: piano and a soft pad' },
    { v: [78, 70, 58, 66], cap: 'Chorus: everything up, strings in' },
    { v: [30, 82, 40, 0], cap: 'Bridge: pad forward, piano back' },
  ];
  const faders = $$('#scene-faders .fill');
  const setScene = (i) => {
    faders.forEach((el, k) => el.style.setProperty('--v', `${Math.max(3, SCENES[i].v[k])}%`));
    $$('[data-scene]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.scene === i)));
    const cap = $('#scene-cap');
    if (cap) cap.textContent = SCENES[i].cap;
  };
  $$('[data-scene]').forEach((b) => b.addEventListener('click', () => setScene(+b.dataset.scene)));
  if (faders.length) setScene(0);

  // ------------------------------------------------------------------------------------------ 16 sounds
  const row = $('#strip-row');
  if (row) {
    const COLS = ['#f08a5d', '#4ec491', '#6cb8f0', '#af80e1', '#f07fb0', '#e8c547', '#5fd0c8', '#c9a0f0'];
    for (let i = 0; i < 16; i++) {
      const s = document.createElement('div');
      s.className = 'strip';
      s.style.setProperty('--c', COLS[i % COLS.length]);
      s.style.setProperty('--h', `${30 + ((i * 37) % 45)}%`);
      row.append(s);
    }
    let n = 4;
    const minus = $('#slot-minus');
    const plus = $('#slot-plus');
    const out = $('#slot-count');
    const draw = () => {
      $$('.strip', row).forEach((s, i) => s.classList.toggle('off', i >= n));
      out.textContent = `${n} sound${n === 1 ? '' : 's'}`;
      minus.disabled = n <= 1;
      plus.disabled = n >= 16;
    };
    minus.addEventListener('click', () => { n = Math.max(1, n - 1); draw(); });
    plus.addEventListener('click', () => { n = Math.min(16, n + 1); draw(); });
    draw();
  }

  // ------------------------------------------------------------------------------------------ chart transpose
  const body = $('#chart-body');
  if (body) {
    const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
    const SHARP_KEYS = new Set([7, 2, 9, 4, 11, 6]); // G D A E B F#: spell with sharps
    const pcOf = (n) => (SHARP.indexOf(n) >= 0 ? SHARP.indexOf(n) : FLAT.indexOf(n));
    const lines = $$('.ch', body).map((el) => ({ el, chords: el.dataset.chords.split(' ').map((c) => {
      const [col, name] = c.split(':');
      return { col: +col, name };
    }) }));
    let shift = 0;
    const tp = (name, names) => name.replace(/[A-G][b#]?/g, (n) => names[(pcOf(n) + shift + 120) % 12]);
    const draw = () => {
      const key = (shift + 120) % 12;
      const names = SHARP_KEYS.has(key) ? SHARP : FLAT;
      for (const l of lines) {
        let s = '';
        for (const c of l.chords) {
          const at = Math.max(c.col, s.length ? s.length + 1 : 0);
          s = s.padEnd(at, ' ') + tp(c.name, names);
        }
        l.el.textContent = s;
      }
      $('#chart-key').textContent = names[key];
      $('#tp-val').textContent = shift > 0 ? `+${shift}` : String(shift);
    };
    $('#tp-up').addEventListener('click', () => { shift = shift >= 11 ? -11 : shift + 1; draw(); });
    $('#tp-down').addEventListener('click', () => { shift = shift <= -11 ? 11 : shift - 1; draw(); });
    draw();
  }

  // ------------------------------------------------------------------------------------------ touch curves
  const CURVES = {
    linear: 'M20 140 C 60 108, 150 42, 210 10',
    light: 'M20 140 C 30 60, 90 20, 210 10',
    heavy: 'M20 140 C 140 135, 190 80, 210 10',
    fixed: 'M20 70 C 80 70, 150 70, 210 70',
  };
  const curve = $('#curve-line');
  $$('[data-curve]').forEach((b) => b.addEventListener('click', () => {
    curve.setAttribute('d', CURVES[b.dataset.curve]);
    curve.style.d = `path("${CURVES[b.dataset.curve]}")`;
    $$('[data-curve]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));

  // ------------------------------------------------------------------------------------------ which file?
  const which = $('#which');
  if (which) {
    const radios = $$('[role="radio"]', which);
    const pick = (arch, focus) => {
      for (const r of radios) {
        const on = r.dataset.arch === arch;
        r.setAttribute('aria-checked', String(on));
        r.tabIndex = on ? 0 : -1;
        if (on && focus) r.focus();
      }
      $$('[data-for]', which).forEach((el) => { el.hidden = el.dataset.for !== arch; });
    };
    radios.forEach((r) => r.addEventListener('click', () => pick(r.dataset.arch, false)));
    which.addEventListener('keydown', (e) => {
      const i = radios.indexOf(document.activeElement);
      if (i < 0 || !['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const step = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? radios.length - 1 : 1;
      pick(radios[(i + step) % radios.length].dataset.arch, true);
    });
    // A guess, never a request: Chromium tells the CPU (userAgentData); Safari and Firefox don't, so they keep the
    // default (Apple Silicon) unless the WebGL renderer names an Intel GPU. Old macOS can't be told apart here.
    const note = $('#which-detected');
    const say = (t) => { note.textContent = t; note.hidden = false; };
    const guess = async () => {
      const ua = navigator.userAgent;
      if (/Windows NT/.test(ua)) {
        pick('windows', false);
        say('This looks like a Windows PC. The Windows version is a first alpha.');
        return;
      }
      if (!/Macintosh|Mac OS X/.test(ua) || 'ontouchend' in document) {
        say('Worship Rig is for the Mac (and the iPad, from Xcode), with a first Windows alpha. Open this page on that computer to download.');
        return;
      }
      let arch = null;
      try {
        const d = navigator.userAgentData;
        if (d && d.getHighEntropyValues) arch = (await d.getHighEntropyValues(['architecture'])).architecture || null;
      } catch { /* not offered */ }
      if (!arch) {
        try {
          const gl = document.createElement('canvas').getContext('webgl');
          const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
          const r = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
          if (/Intel/i.test(r)) arch = 'x86';
          else if (/Apple M|Apple GPU/i.test(r)) arch = 'arm';
        } catch { /* no WebGL */ }
      }
      if (arch === 'x86') {
        pick('intel', false);
        say('This looks like an Intel Mac. Check that macOS is 14.5 or later (Apple menu › About This Mac).');
      } else if (arch === 'arm') {
        say('This looks like an Apple Silicon Mac. Check that macOS is 14.5 or later (Apple menu › About This Mac).');
      }
    };
    guess();
  }
})();
