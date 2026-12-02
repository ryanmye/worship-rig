// Lane N6b (NATIVE-GAPS N6 steps 2-4): the entry module of the native Mac app's importer page (app/exs-host.html),
// loaded by RigImporter.swift in a hidden WKWebView of its own. It runs the importer core (tools/exs/core.mjs and the
// pure modules RigSchemeHandler serves under /exs/) over the Swift primitives (swift-adapter.js), behind 1.x's
// importer state machine (gb-importer.js), and answers the main window's window.rig.garageBand* through Swift:
//   Swift → page   window.__rigExs.request(m, args) → a JSON string: garageBandScan {reindex} | garageBandImport
//                  {keys} | garageBandCancel | garageBandStatus, with importer-host.js's answers
//   page → Swift   webkit.messageHandlers.rigExs {m, ...}: the primitives (config, list, stat, read, realpath, mkdir,
//                  write, rename, remove, link, freeBytes, encoders, convert, convertCancel), plus `ready` (once
//                  this module has its configuration), `progress` {json} (each snapshot, ≤ 10/s, every state change)
//                  and `log` {line}
// Roots, the My Samples home, the allowed output folders and the index cache come from Swift's `config` answer: this
// page never chooses a path, and Swift checks each one again (RigImporterScope).
import { installBufferShim } from '/exs/buffer-shim.mjs';
import { createImporterCore } from '/exs/core.mjs';
import { sha1Hex } from '/exs/sha1.mjs';
import { swiftAdapter } from './swift-adapter.js';
import { createGarageBandImporter, pageWorker, keyMaker } from './gb-importer.js';

installBufferShim(); // parser.mjs reads .exs bytes through Node's Buffer API

const w = window;

/** One message to Swift; resolves the raw reply ({v} | {e, msg} for primitives), never rejects. */
function call(m, args) {
  const h = w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.rigExs;
  if (!h || typeof h.postMessage !== 'function') return Promise.resolve({ e: 'ENOSYS', msg: 'no rigExs handler' });
  try {
    return Promise.resolve(h.postMessage({ ...(args || {}), m })).catch((e) => ({ e: 'EIO', msg: String(e) }));
  } catch (e) {
    return Promise.resolve({ e: 'EIO', msg: String((e && e.message) || e) });
  }
}

/** main.js rig:garageBandImport's own check, before the importer sees the keys. */
const badKeys = (keys) => !Array.isArray(keys) || keys.length > 1000
  || keys.some((k) => typeof k !== 'string' || k.length > 64);

async function boot() {
  const r = await call('config');
  const cfg = r && r.v;
  if (!cfg || !cfg.env) {
    call('log', { line: `importer page: no configuration (${JSON.stringify(r)})` });
    return;
  }
  const core = createImporterCore(swiftAdapter(call, cfg.env));
  const imp = createGarageBandImporter({
    spawn: () => pageWorker(core),
    keyOf: keyMaker(sha1Hex),
    roots: Array.isArray(cfg.roots) && cfg.roots.length ? cfg.roots : null,
    out: () => cfg.out,
    allowedOut: () => cfg.allowedOut || [],
    cache: cfg.cache,
    jobs: cfg.jobs || undefined,
    log: (...a) => call('log', { line: a.join(' ').slice(0, 2000) }),
    onProgress: (snap) => call('progress', { json: JSON.stringify(snap) }),
  });
  const answer = async (m, a) => {
    switch (m) {
      case 'garageBandScan':
        return imp.scan({ reindex: !!(a && a.reindex === true) });
      case 'garageBandImport':
        return badKeys(a && a.keys) ? { error: 'bad-request' } : imp.start(a.keys);
      case 'garageBandCancel':
        return imp.cancel();
      case 'garageBandStatus':
        return imp.status();
      default:
        return { error: `unknown method ${m}` };
    }
  };
  w.__rigExs = {
    /** @returns {Promise<string>} the answer as JSON (Swift parses it: no bridging of nested values) */
    request: async (m, a) => JSON.stringify(await answer(m, a)),
    dispose: () => imp.dispose(),
  };
  call('ready');
}

boot().catch((e) => call('log', { line: `importer page failed to start: ${(e && e.stack) || e}` }));
