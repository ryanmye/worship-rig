// Hand-written part of the engine contract (native/docs/ENGINE_CONTRACT.md is the prose).
// tools/build-engine-api.mjs merges it with the PARAMS table (app/js/shared/params.js) and the instrument catalogue
// (app/js/engine/instruments.js) into engine-api.json. Edit this file, then run the build; never edit the JSON by hand.

// OUT (D42): 1.1.0 = output pairs (additive: hello minor 7, capability 'outputs'; CONTRACT_CHANGES "OUT")
// PLAYNOTES (D67): 1.2.0 = a note aimed at one place (additive: hello minor 8, capability 'noteSlot', `from.slot`)
// SOUNDS (D71): 1.3.0 = plugins' recordings (additive: hello minor 9, capability 'sounds', op and event `sound`)
// ATTACK (D72, D73): 1.4.0 = fade-in, the Room's cuts and the level of a plugin's own notes (additive: hello minor 10,
// capabilities 'noteLevel' (`play {e:'level'}`), 'noteFade' (`play {fade}`,
// slots.<i>.attack) and 'roomCut' (fx.reverb.lowCut / highCut))
// SURROUND (D75): 1.5.0 = a plugin's music around the listener (additive: hello minor 11, capability 'surround': `config
// {surround}`, `play {e:'spot'}`, `play {spot}`, `sound {pos, secs}`)
// STEMS (D78): 1.6.0 = a recording with each part in its own file (additive: hello minor 12, capability 'recParts',
// `rec {parts, names}`, `rec {action:'names'}`)
// SHIMMER (D77): 1.6.0 = the Room's shimmer (additive: hello minor 12, capability 'roomShimmer': fx.reverb.shimmer,
// fx.reverb.shimmerFifth)
// ARP (D76): 1.6.0 = Easy Chord and the arpeggiator (additive: hello minor 12, capability 'noteFx': the rows
// slots.<i>.arp, arpRate, arpOctaves, arpLength, chord, chordBass)
// AUHOST (D90): 1.7.0 = instruments the shell renders (additive: hello minor 13, capability 'ext': slots of type 'au',
// event `ext`)
// NEXTSONG (D91): 1.7.0 = a song's first notes (additive: hello minor 13, capability 'firstNotes': `prepare {first, carry,
// padFade, pads}`, `cache {parts, now}`, `first` in sampleStatus and in the event load {phase: 'samples'})
// ALIVE (D99): 1.8.0 = the pedal's own place (additive: hello minor 14, capability 'pedalDepth': `play {e:'pedal', value}`)
// AFTERGLOW (D97): 1.9.0 = more of a plugin's own notes to the song's Room (additive: hello minor 15, capability 'noteRoom': `room`
// in `play {e:'level'}`)
// OUTCOMP (D101): 1.10.0 = the song's compressor per output pair (additive: hello minor 16, capability 'outputComp':
// `config {compOff}`)
// MIDIOUT (D103): 1.11.0 = a place plays an external synth (additive: hello minor 17, capability 'midiOut': `slots[i].midiOut` in
// a patch, `song {midiOut}`, `midi {action: 'close'}`)
// SOUNDFX (D105): 1.12.0 = effects of one sound (additive: hello minor 18, capability 'soundFx': the rows slots.<i>.fx*)
// SEQ (D106): 1.13.0 = a place's own step pattern and the key note (additive: hello minor 19, capability 'steps': the rows
// slots.<i>.steps, arpSwing, keyNote and the order 'steps' of slots.<i>.arp)
// D108: 1.14.0 = slots.<i>.fxCompFeel (additive; page and core ship together: no capability)
// LEVELS (D112): 1.15.0 = how loud a song is (additive: hello minor 20, capability 'loudness': op `loudness`)
export const CONTRACT_VERSION = '1.15.0';
export const PROTOCOL = 1;

/** Shorthands for argument specs. */
const a = (name, type, extra = {}) => ({ name, type, ...extra });
const WHEN = a('when', 'number', { units: 'engine s', optional: true, note: 'absent/past = now' });

/**
 * Engine methods/properties the app uses (section 1). `bridge` = how the native shim serves it:
 * {op, action?} message, or {local: '...'} answered in the shim (section 6.6). `nativeOnly: true` (UIB) = a 2.0
 * member the web engine (the 1.x oracle) does not have; the controller calls it only when the engine has it.
 */
export const METHODS = [
  // 1.1 lifecycle / device
  { name: 'constructor', kind: 'ctor', sync: true, ref: 'audio.js:232', callers: ['main.js', 'tests', 'tools'],
    args: [a('opts', 'object', { fields: {
      context: 'BaseAudioContext (tests/tools: OfflineAudioContext)', seed: 'uint32 | string (hashSeed)',
      latency: "'interactive' | seconds", manifestUrl: 'string', manifestUrls: 'string[] [factory, ...user]',
      instrumentModules: 'bool = true', lofi: 'bool = true', glue: 'bool = true', cacheMB: 'number = 700',
      sinkId: "string = 'default'", clipOversample: "'none' | '2x' | '4x' = 'none'" } })],
    effect: 'no audio until start()', bridge: { op: 'hello' } },
  { name: 'start', kind: 'method', sync: false, returns: 'Promise<engine>', idempotent: true, ref: 'audio.js:340',
    callers: ['controller.js', 'tests'],
      effect: 'context, graph, registry, first IR, comp makeup; statechange + ready{start}',
    bridge: { op: 'audio', action: 'start' } },
  { name: 'restart', kind: 'method', sync: false, returns: 'Promise<engine>', ref: 'audio.js:455',
    args: [a('o', 'object', { fields: { latency: "'interactive' | s", sinkId: 'string' } })],
    callers: ['controller.js', 'views/settings.js'],
    effect: 'new context, state re-applied, decoded samples kept, statechange{restarted:true}; invalidates prepare ' +
        'tokens',
    bridge: { op: 'audio', action: 'restart' } },
  { name: 'setSinkId', kind: 'method', sync: false, returns: 'Promise<true>', ref: 'audio.js:493',
    args: [a('id', 'string')], callers: ['controller.js'], bridge: { op: 'audio', action: 'output' } },
  { name: 'latency', kind: 'property', writable: true, type: "'interactive' | number", ref: 'audio.js:237',
    callers: ['controller.js:2360'], bridge: { op: 'audio', action: 'restart', field: 'latency' } },
  { name: 'latencyMs', kind: 'getter', sync: true, returns: 'number ms', ref: 'audio.js:448',
    callers: ['controller.js'], bridge: { local: 'state.latencyMs' } },
  { name: 'ctx', kind: 'property', type: 'AudioContext', ref: 'audio.js:234',
    callers: ['controller.js', 'main.js', 'eq-keyboard.js', 'recorder.js', 'midi-clock.js'],
    used: ['state', 'currentTime', 'sampleRate', 'resume()', 'baseLatency', 'outputLatency', 'getOutputTimestamp()',
      'audioWorklet'], bridge: { local: 'ctx facade (state event + tick clock)' } },
  { name: 'sleep', kind: 'method', sync: false, returns: 'Promise<boolean>', ref: 'audio.js:1508',
    args: [a('o', 'object', { fields: { ramp: 's = 0.15' } })], callers: ['controller.js'],
    bridge: { op: 'audio', action: 'sleep' } },
  { name: 'wake', kind: 'method', sync: false, returns: 'Promise<boolean>', idempotent: true, ref: 'audio.js:1549',
    args: [a('o', 'object', { fields: { ramp: 's (default .06, .005 with queued notes)' } })],
      callers: ['controller.js'],
    bridge: { op: 'audio', action: 'wake' } },
  { name: 'sleepState', kind: 'getter', sync: true, returns: "'awake'|'sleeping'|'asleep'|'waking'",
    ref: 'audio.js:1468', callers: ['controller.js'], bridge: { local: 'state.sleep' } },
  { name: 'sleepBlockers', kind: 'method', sync: true, returns: "string[] ⊂ voices|click|pedal|drone|no-audio",
    ref: 'audio.js:1479', callers: ['controller.js'], bridge: { local: 'tick.blockers' } },
  { name: 'setLowResource', kind: 'method', sync: true, returns: 'boolean (new state)', idempotent: true,
    ref: 'audio.js:1430', args: [a('on', 'boolean')], callers: ['controller.js'],
    bridge: { op: 'config', field: 'lowResource' } },
  // 1.2 song switching, memory
  { name: 'prepare', kind: 'method', sync: false, returns: 'Promise<token:int>', ref: 'audio.js:586',
    // NEXTSONG (D91, minor 13, capability 'firstNotes'): the options; an engine without it ignores them
    args: [a('patch', 'Patch'), a('o', 'object', { optional: true, fields: { first: 'boolean', carry: 'boolean',
      padFade: 's 0..30', pads: 'int[] (places 0..15 of the playing song)' } })],
    callers: ['controller.js'], bridge: { op: 'prepare' },
    effect: 'build/reuse instruments, decode, stage reverb (deferred while playing); loading events' },
  { name: 'commit', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:846',
    args: [a('token', 'int'), WHEN], callers: ['controller.js'],
    effect: 'gapless swap: retire old channels, new routing, slot cfgs, FX, wheels, drone.songChanged',
    bridge: { op: 'commit', local: 'boolean from token bookkeeping' } },
  { name: 'preload', kind: 'method', sync: false, returns: 'Promise<true>', ref: 'audio.js:906',
    args: [a('patches', 'Patch[]'), a('o', 'object', { fields: { pin: "'add'|'replace'|'none'|'auto' = 'auto'",
      parts: "('all'|'first')[]?", now: 'boolean?' } })],
    callers: ['controller.js'], bridge: { op: 'cache', action: 'preload' } },
  { name: 'estimatePreloadMB', kind: 'method', sync: false, returns: 'Promise<{mb, exact, samples, capMB}>',
    ref: 'audio.js:987', args: [a('patches', 'Patch[]'), a('o', 'object', { optional: true,
      fields: { parts: "('all'|'first')[]?" } })], callers: ['controller.js'],
    bridge: { op: 'cache', action: 'estimate' } },
  { name: 'retainReverb', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:732',
    args: [a('patches', 'Patch[]')], callers: ['controller.js'], bridge: { op: 'cache', action: 'retainReverb' } },
  { name: 'reloadManifests', kind: 'method', sync: false, returns: 'Promise<instrument[]>', ref: 'audio.js:574',
    callers: ['controller.js', 'views/settings.js'], bridge: { op: 'get', what: 'instruments', reload: true } },
  { name: 'listInstruments', kind: 'method', sync: true, returns: 'instrument[]', ref: 'audio.js:565',
    callers: ['controller.js', 'views/perform.js', 'views/settings.js', 'eq-keyboard.js', 'edit/shell.js',
      'components/instrument-groups.js'], bridge: { op: 'get', what: 'instruments', local: 'cached' } },
  { name: 'cache', kind: 'property', ref: 'audio.js:246', callers: ['main.js:656'], used: ['has(url)', 'entries',
    'failed'], reachIn: true, bridge: { local: 'load{phase:samples} / get sampleStatus' } },
  { name: 'registry', kind: 'property', ref: 'audio.js:247', callers: ['main.js:657'], used: ['samplers'],
    reachIn: true, bridge: { local: 'load{phase:samples} / get sampleStatus' } },
  { name: '_debugStats', kind: 'method', sync: true, returns: 'DebugStats', ref: 'audio.js:2447',
    callers: ['controller.js', 'views/settings.js', 'tests'],
    appReads: ['decodedMB', 'pinnedMB', 'capMB', 'voices', 'nodes', 'retiring', 'lowResource', 'slotLevelTaps'],
    bridge: { op: 'get', what: 'stats', local: 'tick.stats' } },
  // 1.3 params, routing, song-level state
  { name: 'setParam', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1100',
    args: [a('path', 'ParamPath'), a('value', 'any'), a('o', 'object', { fields: { when: 'engine s', glide:
      's (slots.<i>.gain, drone.gain only)' } })], callers: ['controller.js'], bridge: { op: 'set' } },
  { name: 'setTranspose', kind: 'method', sync: true, ref: 'audio.js:1681', args: [a('semis', 'int', { range: [-48,
    48] })],
    callers: ['controller.js'], bridge: { op: 'song', field: 'transpose' } },
  { name: 'setRouting', kind: 'method', sync: true, ref: 'audio.js:1762', args: [a('r', 'Routing'), WHEN],
    callers: ['controller.js'], bridge: { op: 'song', field: 'routing' } },
  { name: 'setTempo', kind: 'method', sync: true, ref: 'audio.js:1685', args: [a('bpm', 'number > 0 | null')],
    callers: ['controller.js'], bridge: { op: 'song', field: 'tempo' } },
  { name: 'setTimeSig', kind: 'method', sync: true, ref: 'audio.js:1701', optional: true,
    args: [a('sig', "'4/4'|'3/4'|'2/4'|'5/4'|'6/8'|'12/8'"), a('o', 'object', { fields: { newBar: 'bool' } })],
    callers: ['controller.js'], bridge: { op: 'song', field: 'timeSig' } },
  { name: 'setKeyContext', kind: 'method', sync: true, ref: 'audio.js:1755', optional: true,
    args: [a('pc', 'int 0..11'), a('minor', 'boolean')], callers: ['controller.js'], bridge: { op: 'song',
      field: 'key' } },
  // OUT (D42, minor 7, capability 'outputs'): the output pair of each layer and of the drone for the current song
  // (song pair numbers: 1 / null = Main, 2 = Out 3–4, … 8 = Out 15–16). Native only: the web engine has one output.
  // A song switch carries the layers' pairs in the patch (Patch.slots[i].output, applied at the commit); this call is
  // for live edits and the drone. The engine plays a pair the device lacks on Main, with one `warn` {code:'output'}.
  { name: 'setOutputs', kind: 'method', sync: true, nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    args: [a('o', 'object', { fields: { slots: '(int 1..8|null)[] (index = slot)', drone: 'int 1..8|null' } }), WHEN],
    callers: ['controller.js'], bridge: { op: 'song', field: 'outputs' } },
  // MIDIOUT (D103, minor 17, capability 'midiOut'): each place's external synth, {port: name, channel 1..16, program? 1..128,
  // bank? 0..16383, only?: true} | null; the song's patch carries them, this is for live edits
  { name: 'midiOuts', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (midiOutRouting)'],
    effect: "true once hello has answered with the capability 'midiOut'", bridge: { local: 'hello caps' } },
  { name: 'setMidiOuts', kind: 'method', sync: true, returns: 'boolean', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('list', 'Array<object|null> (the whole list)'), WHEN],
    callers: ['controller.js (applyMidiOuts)'], bridge: { op: 'song', field: 'midiOut' } },
  { name: 'outputsAvailable', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js'], effect: "true once hello has answered with the capability 'outputs'",
    bridge: { local: 'hello caps' } },
  { name: 'outputPairs', kind: 'method', sync: true, nativeOnly: true, returns: '{available, channels, pairs}',
    ref: 'engine-bridge/bridge-engine.js', callers: ['controller.js'],
    effect: "available once hello has answered with the capability 'outputs'; pairs = floor(channels / 2) of the "
      + 'device now (state.channels)', bridge: { local: 'hello caps + state.channels' } },
  { name: 'setMono', kind: 'method', sync: true, ref: 'audio.js:509', args: [a('on', 'boolean')],
    callers: ['controller.js'], bridge: { op: 'config', field: 'mono' } },
  // UIB (T12 O1): settings.dynamicRange; the web engine has had it since the hardware batch (controller.js calls it
  // through call(), so an engine without it is skipped), the bridge sends config {dynamicRange}
  // TOUCH (D43): the range is 1..6 (was 1..3); same field and reply, so no minor bump (see CONTRACT_CHANGES "TOUCH")
  { name: 'setDynamicRange', kind: 'method', sync: true, returns: 'number (the range in force, 1..6)',
    idempotent: true, ref: 'audio.js:1426', args: [a('range', 'number 1..6 (absent/invalid = 1)')],
    callers: ['controller.js'], bridge: { op: 'config', field: 'dynamicRange' } },
  // 2.0 Settings › Sound (native DECISIONS D1, D2, D4, D5): native-only. The web engine (the 1.x oracle) has none of
  // them, so the controller sends them only when the engine has the setters (engineTakesSound2 / optional()).
  // Settings review item 2 (UIB): listed here instead of allow-listed in surface.test.mjs.
  { name: 'setPolyphony', kind: 'method', sync: false, nativeOnly: true,
    returns: 'Promise<audioConfig> (never rejects)', ref: 'engine-bridge/bridge-engine.js',
    args: [a('n', '32|64|128')], callers: ['controller.js'], bridge: { op: 'config', field: 'polyphony' } },
  { name: 'setVoiceLimit', kind: 'method', sync: false, nativeOnly: true,
    returns: 'Promise<audioConfig> (never rejects)', ref: 'engine-bridge/bridge-engine.js',
    args: [a('v', "'auto'|128|256|512|'off' ('off' = 0 on the wire)")], callers: ['controller.js'],
    bridge: { op: 'config', field: 'voiceLimit' } },
  { name: 'setBufferFrames', kind: 'method', sync: false, nativeOnly: true,
    returns: 'Promise<audioConfig> (bufferFrames = what the device granted)', ref: 'engine-bridge/bridge-engine.js',
    args: [a('n', '64|128|256|512'), a('o', 'object', { fields: { restart: 'bool = true' } })],
    callers: ['controller.js'], effect: 'recorded synchronously; travels with the next audio start/restart',
    bridge: { op: 'audio', action: 'restart', field: 'bufferFrames' } },
  { name: 'setDroneFreeze', kind: 'method', sync: true, nativeOnly: true, returns: 'boolean (new state)',
    idempotent: true, ref: 'engine-bridge/bridge-engine.js', args: [a('on', 'boolean (default true)')],
    callers: ['controller.js'], effect: 'true = the drone plays a frozen loop while low-resource is on (1.x); ' +
        'false = always the live drone (DECISIONS D5)',
    bridge: { op: 'config', field: 'droneFreeze' } },
  { name: 'eqAudition', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1272',
    args: [a('slot', 'int 0..15'), a('mode', "'bypass'|'on'"), WHEN], callers: ['eq-keyboard.js'],
    bridge: { op: 'config', field: 'eqAudition' } },
  { name: 'getEqResponse', kind: 'method', sync: true, returns: 'Float32Array | {total, bands} | null',
    ref: 'audio.js:1255', args: [a('slot', 'int'), a('freqs', 'number[] Hz'), a('o', 'object',
      { fields: { perBand: 'bool' } })],
    callers: ['eq-keyboard.js'], bridge: { local: 'shared/eq-math.js eqResponseDb at engine sampleRate' } },
  { name: 'getSlotPlayRange', kind: 'method', sync: true, returns: 'PlayRange | null', ref: 'audio.js:1295',
    args: [a('slot', 'int')], callers: ['eq-keyboard.js'], bridge: { local: 'patch + transpose + instrument.range' } },
  // CORE2B (PARITY "UI parity" row 1, UIC O4): contracted read-back of a param (was notContract "tests only"). Sync
  // like audio.js; the shim answers from its mirror (the value native last answered to `get param`, else its own
  // clamped setParam value, else the committed patch) and reconciles every unconfirmed read with one `get param`.
  { name: 'getParam', kind: 'method', sync: true, returns: 'PARAMS value | undefined', ref: 'audio.js:1221',
    args: [a('path', 'ParamPath')], callers: ['tests (test/phase2/ui-core: __t.param)'],
    effect: 'the value the engine holds (PARAMS value space: number, boolean, enum name, \'natural\'); undefined for ' +
      'an empty slot or an unset optional row',
    bridge: { op: 'get', what: 'param', local: 'mirror reconciled by get param' } },
  { name: 'drone.setKey', kind: 'method', sync: true, returns: 'boolean', ref: 'drone.js:405',
    args: [a('pc', 'int'), a('o', 'object', { fields: { minor: 'bool', fade: 's', when: 'engine s' } })],
    callers: ['controller.js'], bridge: { op: 'drone', field: 'key' } },
  { name: 'drone.configure', kind: 'method', sync: true, ref: 'drone.js:365', args: [a('d', 'SongDrone'), WHEN],
    callers: ['controller.js'], bridge: { op: 'drone', field: 'config' } },
  { name: 'drone.attachFiles', kind: 'method', sync: true, returns: 'int (keyed files)', ref: 'drone.js:981',
    args: [a('list', '{name, url}[]')], callers: ['controller.js'], bridge: { op: 'drone', field: 'files' } },
  { name: 'drone.cfg / drone.key / drone.files', kind: 'property', reachIn: true, ref: 'drone.js:176-181',
    callers: ['views/perform.js:1399,1542', 'controller.js:1714'], bridge: { local: 'mirror of sent drone state' } },
  // 1.4 perform
  // KBD (D42, minor 6, capability 'noteSource'): `from` = the note's / pedal's source {port, keyboard, channel}
  // (native only: the controller passes it only to an engine whose `noteSources` is true; the web engine never gets
  // it). With `from` the engine nets the sources itself (see setLayerInputs).
  { name: 'noteOn', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:2113',
    args: [a('note', 'int 0..127'), a('vel', 'int 1..127 (0 = off)', { default: 100 }),
      a('o', 'object', { fields: { when: 'engine s', touch: 'compiled touch | {shape,min,max,top}',
        from: 'NoteFrom {port, keyboard?, channel?, slot?} (KBD, native only; slot: PLAYNOTES D67)',
        fade: 's 0..8 (ATTACK D72, native only): this note\'s fade-in in place of its slots\' own' } })],
    callers: ['controller.js'], bridge: { op: 'play', e: 'on' } },
  { name: 'noteOff', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:2173', args: [a('note', 'int'),
    WHEN, a('from', 'NoteFrom', { optional: true, note: 'o.from (KBD, native only)' })],
    callers: ['controller.js'], bridge: { op: 'play', e: 'off' } },
  { name: 'sustain', kind: 'method', sync: true, returns: 'boolean', idempotent: true, ref: 'audio.js:2193',
    args: [a('down', 'boolean'), WHEN, a('from', 'NoteFrom', { optional: true,
      note: 'o.from (KBD, native only): this input\'s pedal; the sustain is their OR; any call (also an "up" that ' +
        'changes nothing) tells the core this keyboard has a pedal (D50)' })],
    callers: ['controller.js'], bridge: { op: 'play', e: 'pedal' } },
  // ALIVE (D99, minor 14, capability 'pedalDepth'): for a piano with half pedalling; `sustain` alone holds and lets go
  { name: 'pedalDepth', kind: 'method', sync: true, returns: 'boolean', idempotent: true, nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('value', 'number', { note: '0 (up) .. 1 (down)' })],
    callers: ['controller.js'], bridge: { op: 'play', e: 'pedal' } },
  { name: 'pedalDepths', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js'],
    effect: "true once hello has answered with the capability 'pedalDepth'", bridge: { local: 'hello caps' } },
  // KBD (D42): each layer's Keyboard / Channel filter, as the controller resolves it (a named keyboard that is not
  // connected is sent as Any). One entry per slot 0..15, null = Any. With no filter the engine nets the sources as
  // controller.js did (first note-on plays, last note-off releases, sustain = OR of the pedals): today's sound. With
  // a filter, a source plays only the layers that accept it ('@kb' / '@ui', the computer and on-screen keys: every
  // layer, D50), a layer's voice lives while any accepting source holds the note, and a released note goes under its
  // own keyboard's pedal (by device name) once that keyboard has sent a pedal call since launch, else under any
  // pedal (KBD2, D50).
  { name: 'setLayerInputs', kind: 'method', sync: true, nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    args: [a('inputs', '({keyboard?, channel?}|null)[] (16)'), WHEN], callers: ['controller.js'],
    bridge: { op: 'song', field: 'inputs' } },
  { name: 'noteSources', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js', 'views/edit/panels/slot.js (through controller.keyboardRouting)'],
    effect: "true once hello has answered with the capability 'noteSource'", bridge: { local: 'hello caps' } },
  // PLAYNOTES (D67, minor 8, capability 'noteSlot'): `from.slot` (0..15) aims a source's notes at that one place,
  // whatever its key range and keyboard / channel filter (a plugin's play.notes `place`); each (port, slot) is its own
  // source. Without it, a source plays as KBD says.
  { name: 'noteSlots', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (pluginNote)'],
    effect: "true once hello has answered with the capability 'noteSlot'", bridge: { local: 'hello caps' } },
  // NEXTSONG (D91, minor 13, capability 'firstNotes')
  { name: 'firstNotes', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js'],
    effect: "true once hello has answered with the capability 'firstNotes'", bridge: { local: 'hello caps' } },
  { name: 'firstNotesReady', kind: 'method', sync: true, returns: 'boolean', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('patch', 'Patch')], callers: ['controller.js (songState)'],
    bridge: { local: 'load{phase:samples} / get sampleStatus: first' } },
  // ATTACK (D72, minor 10, capability 'noteFade'): the core takes a note's own fade-in (`play {fade}`) and plays
  // slots.<i>.attack. 'roomCut' (the same minor): it plays fx.reverb.lowCut / highCut.
  { name: 'noteFades', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (pluginNote)'],
    effect: "true once hello has answered with the capability 'noteFade'", bridge: { local: 'hello caps' } },
  // ATTACK (D73, minor 10, capability 'noteLevel'): the level of a plugin's own notes ('@plugin:' sources), held ones
  // included, from where it is now; null = back to 1 (leaving notes keep theirs). Never the player's notes.
  { name: 'noteLevels', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (canLevelPlugins)'],
    effect: "true once hello has answered with the capability 'noteLevel'", bridge: { local: 'hello caps' } },
  // AFTERGLOW (D97, minor 15, capability 'noteRoom'): pluginLevel's `room` works
  { name: 'noteRooms', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (canRoomPlugins)'],
    effect: "true once hello has answered with the capability 'noteRoom'", bridge: { local: 'hello caps' } },
  { name: 'pluginLevel', kind: 'method', sync: true, returns: 'boolean', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('l', 'object | null', { fields: { level: '0..1.5',
      secs: 's 0.05..60', slot: 'int 0..15 (absent = every place)', cut: 'Hz 1000..20000 (absent = as it is)',
      room: '0..1 (absent = as it is)' } }),
      WHEN],
    callers: ['controller.js (pluginLevel)'], bridge: { op: 'play', e: 'level' } },
  // SURROUND (D75, minor 11, capability 'surround'; not in the iPad profile): a plugin's notes and sounds round the
  // listener. The core turns it off under Mono output, nothing else does (until 2.14.1 low-resource mode played
  // headphones as speakers); only a plugin's own voices on sampled instruments and its own sounds are ever placed.
  { name: 'surroundAvailable', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (canSurround)'],
    effect: "true once hello has answered with the capability 'surround'", bridge: { local: 'hello caps' } },
  { name: 'setSurround', kind: 'method', sync: true, returns: 'boolean', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('mode', "'off'|'headphones'|'speakers'")],
    callers: ['controller.js (applySurround)'], bridge: { op: 'config', field: 'surround' } },
  { name: 'pluginSpot', kind: 'method', sync: true, returns: 'boolean', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('spot', 'int 0..15'), a('pos', 'object', { fields: {
      az: 'deg -180..180 (0 in front, 90 right)', el: 'deg -30..75', dist: 'm 2..60', width: 'deg 0..120' } }),
      a('secs', 's', { optional: true })],
    callers: ['controller.js (pluginSpot)'], bridge: { op: 'play', e: 'spot' } },
  // SOUNDFX (D105, minor 18, capability 'soundFx'): the rows slots.<i>.fx* are played
  { name: 'soundFx', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['views/v6/edit/sound-fx.js (playsSoundFx)'],
    effect: "true once hello has answered with the capability 'soundFx'", bridge: { local: 'hello caps' } },
  // OUTCOMP (D101, minor 16, capability 'outputComp'): the output pairs that the song's compressor leaves alone
  { name: 'outputComp', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (outputRouting)'],
    effect: "true once hello has answered with the capability 'outputComp'", bridge: { local: 'hello caps' } },
  { name: 'setCompOff', kind: 'method', sync: true, returns: 'boolean', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('pairs', 'int[] 2..8 (the whole list)')],
    callers: ['controller.js (applyOutputComp)'], bridge: { op: 'config', field: 'compOff' } },
  // SEQ (D106, minor 17, capability 'steps')
  { name: 'stepPatterns', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['views/v6/edit/instrument.js (Chord & Arp, Voices)'],
    effect: "true once hello has answered with the capability 'steps'", bridge: { local: 'hello caps' } },
  // LEVELS (D112, minor 20, capability 'loudness'): how loud a song is, without a sound
  { name: 'measuresLoudness', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (canMeasureLoudness)'],
    effect: "true once hello has answered with the capability 'loudness'", bridge: { local: 'hello caps' } },
  { name: 'songLoudness', kind: 'method', sync: false, returns: 'Promise<{lufs?, peak?, stopped?}>', nativeOnly: true,
    ref: 'engine-bridge/bridge-engine.js', args: [a('patch', 'Patch'), a('phrase', '{notes, pedal, seconds, tempo?}')],
    callers: ['controller.js (songLoudness)'], bridge: { op: 'loudness', action: 'measure' } },
  { name: 'stopLoudness', kind: 'method', sync: true, nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (stopLoudness)'], bridge: { op: 'loudness', action: 'stop' } },
  // STEMS (D78, minor 12, capability 'recParts')
  { name: 'recordsParts', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (canRecordParts)'],
    effect: "true once hello has answered with the capability 'recParts'", bridge: { local: 'hello caps' } },
  // SOUNDS (D71, minor 9, capability 'sounds'): a plugin's recordings, played by the native core. The page names one by
  // the ref Swift gave the core with `sound {action:'file'}`; it never sees a path. Events: `sound`.
  { name: 'sounds', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (pluginSound)'],
    effect: "true once hello has answered with the capability 'sounds'", bridge: { local: 'hello caps' } },
  // AUHOST (D90, minor 13, capability 'ext'): a slot's instrument may be {type:'au', id, state, song}. Events: `ext`.
  { name: 'externals', kind: 'property', nativeOnly: true, ref: 'engine-bridge/bridge-engine.js',
    callers: ['controller.js (enginePatch)', 'audio-units.js'],
    effect: "true once hello has answered with the capability 'ext'", bridge: { local: 'hello caps' } },
  { name: 'pluginSound', kind: 'method', nativeOnly: true, returns: 'Promise', ref: 'engine-bridge/bridge-engine.js',
    args: [a('action', "'play'|'set'|'stop'"), a('o', 'object', { optional: true, fields: { ref: 'string',
      owner: 'string', loop: 'bool', gain: '0..1', room: '0..1', fade: 's', offset: 's',
      pos: "{az, el, dist, width} | 'around' (D75)", secs: 's' } })],
    callers: ['controller.js (pluginSound)'], bridge: { op: 'sound' } },
  { name: 'pitchBend', kind: 'method', sync: true, ref: 'audio.js:2017', args: [a('x', 'number', { range: [-1, 1] }),
    WHEN],
    callers: ['controller.js'], bridge: { op: 'play', e: 'bend' } },
  { name: 'modWheel', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1963',
    args: [a('v', 'number 0..1'), WHEN], callers: ['controller.js'], bridge: { op: 'play', e: 'wheel', src: 'mod' } },
  { name: 'expression', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1966',
    args: [a('v', 'number 0..1'), WHEN], callers: ['controller.js'], bridge: { op: 'play', e: 'wheel', src: 'expr' } },
  { name: 'volumeCC', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1969',
    args: [a('v', 'number 0..1'), WHEN], callers: ['controller.js'], bridge: { op: 'play', e: 'wheel', src: 'vol' } },
  { name: 'setWheel', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1903',
    args: [a('source', "'mod'|'expr'|'vol'|'virtual'"), a('v', 'number 0..1'),
      a('o', 'object', { fields: { when: 'engine s', glide: "s ('virtual' only)" } })],
    callers: ['controller.js'], bridge: { op: 'play', e: 'wheel' } },
  { name: 'swell', kind: 'method', sync: true, returns: 'boolean', ref: 'audio.js:1978',
    args: [a('start', 'boolean | undefined (toggle)'), WHEN], callers: ['controller.js'], bridge: { op: 'play',
      e: 'swell' } },
  { name: 'allNotesOff', kind: 'method', sync: true, ref: 'audio.js:2318', args: [WHEN], callers: ['controller.js'],
    bridge: { op: 'play', e: 'panic' } },
  { name: 'fadeOutAll', kind: 'method', sync: true, ref: 'audio.js:2344',
    args: [a('seconds', 'number ≥ .05', { default: 6 }), WHEN], callers: ['controller.js'], bridge: { op: 'play',
      e: 'fade' } },
  { name: 'noteInput', kind: 'method', sync: true, optional: true, ref: 'audio.js:1400', args: [WHEN],
    callers: ['controller.js:1887'], bridge: { op: 'play', e: 'input' } },
  { name: 'wheelValues', kind: 'method', sync: true, returns: '{mod, expr, vol, owner, swelling}', ref: 'audio.js:1973',
    callers: ['views/perform.js:1034'], bridge: { local: 'tick.runtime' } },
  { name: 'getRuntimeState', kind: 'method', sync: true, returns: '{wheel:{mod,expr,vol}, modOwner, faded}',
    ref: 'audio.js:2401', callers: ['views/perform.js:1514', 'controller.js'], bridge: { local: 'tick.runtime' } },
  { name: 'applyRuntimeState', kind: 'method', sync: true, ref: 'audio.js:2406', args: [a('r', 'RuntimeState'), WHEN],
    callers: ['controller.js'], bridge: { local: 'no-op: native state survives device restarts' } },
  { name: 'pedal', kind: 'property', type: 'boolean', ref: 'audio.js:308', callers: ['views/perform.js:1513'],
    reachIn: true, bridge: { local: 'tick.pedal' } },
  // 1.5 click, meters, recording
  { name: 'clickStart', kind: 'method', sync: true, optional: true, returns: '{t0, downbeat} | null',
    ref: 'audio.js:1712',
    args: [a('o', 'object', { fields: { countIn: 'bars = 0', quietAfter: 'bool', when: 'engine s' } })],
    callers: ['controller.js'], bridge: { op: 'click', action: 'start' } },
  { name: 'clickStop', kind: 'method', sync: true, optional: true, returns: 'boolean', ref: 'audio.js:1722',
    args: [WHEN],
    callers: ['controller.js'], bridge: { op: 'click', action: 'stop' } },
  { name: 'setClick', kind: 'method', sync: true, optional: true, returns: '{output, auxAvailable} | null',
    ref: 'audio.js:1731', args: [a('cfg', 'object', { fields: { level: '0..1', record: 'bool',
      output: "'main'|'aux' | int 2..8 (OUT, native only: a pair number; 2 = 'aux')" } }), WHEN],
    callers: ['controller.js'], bridge: { op: 'click', action: 'config' } },
  { name: 'clickState', kind: 'method', sync: true, optional: true, returns: 'ClickState | null', ref: 'audio.js:1737',
    callers: ['controller.js'], bridge: { local: 'click event' } },
  { name: 'clickOutputs', kind: 'method', sync: true, optional: true, returns: '{aux, channels}', ref: 'audio.js:1742',
    callers: ['controller.js'], bridge: { local: 'state.channels' } },
  { name: 'setClockSink', kind: 'method', sync: true, optional: true, ref: 'audio.js:1750',
    args: [a('fn', '([{t, data}]) => void | null')], callers: ['controller.js', 'midi-clock.js'],
    bridge: { op: 'config', field: 'midiClock', note: 'MIDI clock out moves native' } },
  { name: 'analyserL', kind: 'getter', returns: 'AnalyserNode (fftSize 2048) on out L', ref: 'audio.js:442',
    callers: ['components/meter.js', '_fallback-components.js', 'eq-keyboard.js'],
    used: ['fftSize', 'frequencyBinCount', 'getFloatTimeDomainData', 'getFloatFrequencyData', 'context.state'],
    bridge: { local: 'analyser facade on tick.out / tick.rta' } },
  { name: 'analyserR', kind: 'getter', returns: 'AnalyserNode (fftSize 2048) on out R', ref: 'audio.js:445',
    callers: ['components/meter.js', 'eq-keyboard.js'], bridge: { local: 'analyser facade on tick.out / tick.rta' } },
  { name: 'slotLevel', kind: 'method', sync: true, returns: '{peak, rms} | null', ref: 'audio.js:1336',
    args: [a('slot', 'int 0..15')], callers: ['controller.js (→ components/levelMeter.js)'],
    bridge: { local: 'tick.slots (subscribed via config.meters.slots)' } },
  { name: 'recordTap', kind: 'getter', returns: 'GainNode on out', ref: 'audio.js:439', callers: ['recorder.js'],
    bridge: { op: 'rec' } },
  { name: 'addEventListener', kind: 'method', sync: true, ref: 'EventTarget',
    callers: ['controller.js', 'main.js', 'views/perform.js', 'edit/shell.js', 'eq-keyboard.js'],
      bridge: { local: 'events' } },
];

/** Exists on AudioEngine but is not part of the contract (section 1.7). */
export const NOT_CONTRACT = [
  { name: 'at', reason: 'test hook (31 test files); golden scripts use timed messages instead' },
  { name: 'getState', reason: 'restart-internal + tests' },
  { name: 'applyState', reason: 'restart-internal + tests' }, { name: 'heldChord', reason: 'tests' },
  { name: 'activeNotes', reason: 'tests' }, { name: 'quietFor', reason: 'internal (reverb quiet builds) + tests' },
  { name: 'slotTapCount', reason: 'tests' }, { name: 'offline', reason: 'tests' }, { name: 'dispose', reason: 'tests' },
  { name: 'lowResource', reason: 'getter read by tests only (the app keeps its own flag)' },
  { name: '_fade', reason: 'perform.js fallback when getRuntimeState is missing' },
  { name: '_factorFor', reason: 'mirrored in perform.js, never called' },
  { name: 'stats event', reason: 'emitted, no listener' },
  { name: '_setDroneFreezeOptions, _droneFreezeEnv, _teardown, _slotTouch, _sampleJobs, _rewarmPins, ' +
      '_trimReverbUnits, _disposeChannel',
    reason: 'test hooks' },
  { name: 'Reverb.swapTo', reason: 'unused alias' },
];

export const EVENTS = [
  { name: 'statechange', detail: '{state, latencyMs, restarted?}', listeners: ['controller.js:2425', 'main.js:1044',
    'eq-keyboard.js'],
    bridge: 'state' },
  { name: 'ready', detail: "{phase:'start'} | {phase:'preload', decodedMB, pinnedMB, deferred}",
    listeners: ['controller.js', 'views/perform.js', 'edit/shell.js', 'eq-keyboard.js'], bridge: 'load' },
  { name: 'loading', detail: '{slot, progress, token}', listeners: ['controller.js', 'eq-keyboard.js'],
    bridge: 'load' },
  { name: 'instruments', detail: '{count}', listeners: ['views/perform.js', 'edit/shell.js', 'eq-keyboard.js'],
    bridge: 'load' },
  { name: 'wheel', detail: "{source, value} | {source:'mod', value, hardware, pickup:true}",
    listeners: ['controller.js'],
    bridge: 'wheel' },
  { name: 'notes', detail: '{held:Set<int>}', listeners: ['controller.js'], bridge: 'notes' },
  { name: 'chord', detail: '{chord:{name, root, quality, bass}|null}', listeners: ['controller.js'],
    bridge: 'notes.chord' },
  { name: 'click', detail: 'ClickState', listeners: ['controller.js'], bridge: 'click' },
  { name: 'sleep', detail: "{state:'sleeping'|'asleep'|'awake', wakeMs?, queued?}", listeners: ['controller.js'],
    bridge: 'state' },
  { name: 'warn', detail: '{message}', listeners: ['controller.js'], bridge: 'warn' },
];

export const DEBUG_STATS = ['voices', 'nodes', 'retiring', 'decodedMB', 'pinnedMB', 'referencedMB', 'capMB', 'sounding',
  'pedaled', 'timers', 'lowResource', 'slotLevelTaps', 'reverbUnits', 'reverbQuietWaiting', 'fxAsleep', 'droneFrozen',
  'droneLoopSec', 'droneRenderMs', 'droneRenders', 'droneFreezeMB', 'droneSeam', 'droneFreezePending',
  'droneFreezeReused', 'droneRenderMaxStepMs', 'audioSleep', 'click', 'lastWake'];

/**
 * Smoothing / driver per PARAMS pattern (first match wins). `co` = coalesced key (10 ms per key, event time).
 */
export const PARAM_BEHAVIOUR = [
  { match: '^slots\\.<i>\\.gain$', co: 'path',
    smoothing: 'trackedMove: glide>0 linear from tracked value; else setTarget tau 15 ms (+12 tau snap); fresh ' +
      'channel: set', drives: 'Channel.fader.gain', ref: 'audio.js:1206' },
  { match: '^slots\\.<i>\\.pan$', co: 'path', smoothing: 'setTarget tau 15 ms', drives: 'StereoPannerNode.pan',
    ref: 'audio.js:1214' },
  { match: '^slots\\.<i>\\.sends\\.', co: 'path', smoothing: 'setTarget tau 15 ms', drives: 'post-pan send gain',
    ref: 'audio.js:1174' },
  { match: '^slots\\.<i>\\.width$', co: 'path',
    smoothing: 'setTarget tau 15 ms on wNarrow=min(w,1)-1, wWide=max(0,w-1); w = width*widthDefault clamped 0..2.25',
    drives: 'Channel width M/S', ref: 'fx.js:2052' },
  { match: '^slots\\.<i>\\.eq\\.', co: 'slots.<i>.eq',
    smoothing: 'SlotEq.set: Hz exp glide 15 ms, Q/gain tau 15 ms, type change 30+30 ms fade at 0 dB, filter-set ' +
      'change: 50 ms muted warm + 30 ms linear chain crossfade; k-rate', drives: 'SlotEq', ref: 'fx.js:1805' },
  { match: '^slots\\.<i>\\.touch\\.', co: null, smoothing: 'none (next noteOn)',
    drives: 'velocity curve (velocityCurve custom)', ref: 'audio.js:1179' },
  { match: '^slots\\.<i>\\.(release|pedalHold)$', co: null, smoothing: 'none (read at release / key-up under pedal)',
    drives: 'voice release / pedal hold', ref: 'audio.js:2222' },
  { match: '^slots\\.<i>\\.attack$', co: null, smoothing: 'none (next noteOn)',
    drives: 'sampler voice fade-in (equal power)', ref: 'native only (D72)' },
  { match: '^slots\\.<i>\\.(arp|arpRate|arpOctaves|arpLength|arpFeel|chord|chordBass)$', co: null,
    smoothing: 'none (a running arpeggio from its next step; a chord from the next key)',
    drives: 'note effects between the keys and the instrument (model/notefx)', ref: 'native only (D76)' },
  { match: '^slots\\.<i>\\.fx', co: 'slots.<i>.fx',
    smoothing: 'an effect comes and goes over the dry sound in 30 ms; knobs glide, tau 30 ms; rotors take their own time',
    drives: "the sound's own effects, before its fader, EQ and sends", ref: 'fx/sound_fx.h (D105)' },
  { match: '^slots\\.<i>\\.(steps|arpSwing|keyNote)$', co: null,
    smoothing: 'none (a running pattern from its next step; the key note from the next key)',
    drives: 'the step pattern and the key note (model/notefx)', ref: 'native only (D106)' },
  { match: '^slots\\.<i>\\.bendEnabled$', co: null, smoothing: 'immediate inst.setBend', drives: 'instrument bend',
    ref: 'audio.js:1215' },
  { match: '^slots\\.<i>\\.(octave|transpose|lowNote|highNote|sustain|mono|velocityCurve)$', co: null,
    smoothing: 'none (next noteOn/noteOff)', drives: 'note mapping', ref: 'audio.js:1217' },
  { match: '^slots\\.<i>\\.params\\.<key>$', co: 'path',
    smoothing: "instrument's own (inst.setParam(key, v, t)); numbers clamped to the instrument meta",
    drives: 'instrument', ref: 'audio.js:1164' },
  { match: '^fx\\.reverb\\.(size|damp)$', co: null,
    smoothing: 'Reverb.request: 300 ms debounce, IR bucket off-thread, 0.8 s equal-power unit crossfade',
    drives: 'reverb unit (IR)', ref: 'fx.js:1058' },
  { match: '^fx\\.reverb\\.predelay$', co: 'path', smoothing: '0.5 s equal-power crossfade between two predelay lines',
    drives: 'reverb predelay', ref: 'fx.js:1021' },
  { match: '^fx\\.reverb\\.returnGain$', co: 'path', smoothing: 'setTarget tau 15 ms', drives: 'Reverb.ret',
    ref: 'audio.js:1135' },
  { match: '^fx\\.reverb\\.(lowCut|highCut)$', co: 'path',
    smoothing: 'on / off a 30 ms linear crossfade at the cut; between two cuts an octave glide, tau 40 ms, k-rate',
    drives: 'reverb return low cut / high cut', ref: 'native only (D72)' },
  { match: '^fx\\.reverb\\.shimmer(Fifth)?$', co: 'path', smoothing: 'glide tau 80 ms; 0 = the loop is not there',
    drives: 'reverb feedback through the octave shifter', ref: 'native only (D77)' },
  { match: '^fx\\.delay\\.(time|sync)$', co: 'fx.delay.time',
    smoothing: '<=5%: linear delay glide max(.5, 20|d|) s; else line switch', drives: 'delay lines',
    ref: 'fx.js:1262' },
  { match: '^fx\\.delay\\.feedback$', co: 'path', smoothing: 'setTarget tau 15 ms on 4 feedback gains (wash override)',
    drives: 'delay feedback', ref: 'fx.js:1172' },
  { match: '^fx\\.delay\\.returnGain$', co: 'path', smoothing: 'setTarget tau 15 ms', drives: 'Delay.ret',
    ref: 'audio.js:1138' },
  { match: '^fx\\.delay\\.', co: 'path', smoothing: 'applyAll: pingpong matrix + tone LPF (1200*10^tone Hz) tau 15 ms',
    drives: 'delay lines', ref: 'fx.js:1253' },
  { match: '^fx\\.chorus\\.(rate|depth)$', co: 'path',
    smoothing: 'setTarget tau 50 ms; rate clamped .15..1.5, voice 2 x1.07; depth 2 ms x depth', drives: 'chorus LFOs',
    ref: 'fx.js:1363' },
  { match: '^fx\\.chorus\\.returnGain$', co: 'path', smoothing: 'setTarget tau 15 ms', drives: 'Chorus.ret',
    ref: 'audio.js:1147' },
  { match: '^fx\\.lofi\\.', co: 'fx.lofi',
    smoothing: 'Lofi.apply (filters tau 15 ms, LFO depths/crackle tau 50 ms, curves stepped, 30 ms engage crossfade)',
    drives: 'lofi', ref: 'fx.js:1499' },
  { match: '^fx\\.eq\\.', co: 'path', smoothing: 'setTarget tau 15 ms, dB clamped +-12', drives: 'master EQ biquads',
    ref: 'fx.js:2241' },
  { match: '^fx\\.comp\\.amount$', co: 'path',
    smoothing: 'setGlue: 0 = 30 ms crossfade then disconnect; >0 engage after 0.3 s, 30 ms crossfade; changes tau 15 ' +
      'ms', drives: 'glue compressor', ref: 'fx.js:2266' },
  { match: '^master\\.volume$', co: 'path', smoothing: 'setTarget tau 15 ms', drives: 'fx.master.gain',
    ref: 'audio.js:1125' },
  { match: '^drone\\.gain$', co: null,
    smoothing: 'trackedMove to swell-adjusted target (glide or tau 15 ms); parks after 10 s at 0',
    drives: 'Drone.level', ref: 'drone.js:280' },
  { match: '^drone\\.width$', co: null, smoothing: 'setTarget tau 20 ms on the L/R matrix a=(1+w)/2, b=(1-w)/2',
    drives: 'drone width', ref: 'drone.js:321' },
  { match: '^drone\\.(brightness|movement)$', co: null,
    smoothing: "drone-osc params drift=1+6m, unisonDrift=1.6+8m, lfoDepth=20+600m, brightness->morph; crossing .6 " +
      "revoices", drives: 'drone voices', ref: 'drone.js:336' },
  { match: '^drone\\.fade$', co: null, smoothing: 'state (key/mode change fade)', drives: 'drone',
    ref: 'drone.js:412' },
];

/** Bridge v1 (section 6). */
export const BRIDGE = {
  transport: {
    jsToNative: { apple: 'window.webkit.messageHandlers.rig.postMessage(msg)',
      windows: 'window.chrome.webview.postMessage(msg)' },
    nativeToJs: { apple: 'evaluateJavaScript("window.__rigNative.receive(<json>)")', windows: 'PostWebMessageAsJson' },
    batching: 'native → JS: one message or an ordered array per main-thread turn',
  },
  envelope: {
    request: '{v:1, op, id?, ...args}  — with id: exactly one reply; without: fire-and-forget (errors → warn event)',
    reply: '{v:1, re:id, ok:true, result} | {v:1, re:id, ok:false, error:{code, message, detail?}}',
    event: '{v:1, ev, ...data}',
    ids: 'positive integers, unique per page load; replies may arrive out of order',
    ordering: 'native applies JS messages strictly FIFO on one control queue; async work completes later without ' +
        'blocking it',
  },
  versioning: 'hello first; unknown fields ignored both ways; additive = minor + capability string; breaking = new ' +
      'v; mismatched v → error protocol',
  errors: ['protocol', 'bad-request', 'unknown-op', 'unknown-param', 'not-started', 'stale-token', 'superseded',
    'decode',
    'device', 'unsupported', 'busy', 'internal'],
  timing: {
    engineTime: 'seconds = frames rendered by the core / sampleRate since engine creation; monotonic; continues ' +
        'across device restarts; pauses while asleep',
    when: 'engine seconds; absent/null/<= render position ⇒ first frame of the next block; later ⇒ sample-accurate ' +
        'at round(when*sr); internal timers on 128-frame quanta',
    currentTime: 'shim: t_tick + (performance.now() - perfAtReceive)/1000, capped at t_tick + 0.25 s, never decreasing',
    outputTimestamp: '{contextTime: t_tick - outputLatency, performanceTime}',
    midiDirect: 'CoreMIDI host time → frame, + one block fixed delay when route.jitterFree',
  },
  ops: [
    { op: 'hello', args: { protocol: 'int', app: 'string', caps: 'string[]?' },
      reply: '{protocol, minor, engine, caps, sampleRate, seed}' },
    // bufferFrames: T00c / DECISIONS D2 (host buffer size; kept across restarts; the reply/state carry the grant)
    { op: 'audio', args: { action: "'start'|'restart'|'output'|'sleep'|'wake'", latency: "'interactive'|s?",
      deviceId: 'string?', ramp: 's?', bufferFrames: '64|128|256|512?' },
      reply: '{state, sleep, latencyMs, sampleRate, deviceId, channels, bufferFrames} | sleep/wake {done}',
      maps: ['start', 'restart', 'setSinkId', 'latency', 'sleep', 'wake'] },
    { op: 'prepare', args: { patch: 'Patch', first: 'bool?', carry: 'bool?', padFade: 's?', pads: 'int[]?' },
      reply: '{token}', maps: ['prepare'] },
    { op: 'commit', args: { token: 'int', when: 'engine s?' }, reply: '{committed}', maps: ['commit'] },
    { op: 'cache', args: { action: "'preload'|'estimate'|'retainReverb'", patches: 'Patch[]',
      pin: "'add'|'replace'|'none'|'auto'?", parts: 'string[]?', now: 'bool?' },
      reply: 'preload {decodedMB, pinnedMB, deferred} | estimate {mb, exact, samples, capMB} | retain {ok}',
      maps: ['preload', 'estimatePreloadMB', 'retainReverb'] },
    // path/value are required unless `batch` is given (SETUP_REVIEW G2)
    { op: 'set', args: { path: 'ParamPath?', value: 'any?', glide: 's?', when: 'engine s?',
      batch: '[[path, value, glide?]]?' },
      reply: '{applied} | {applied: bool[]}', maps: ['setParam'] },
    // inputs: KBD (D42, minor 6, capability 'noteSource'): the layer filters (setLayerInputs)
    // outputs: OUT (D42, minor 7, capability 'outputs'): {slots: [pair number|null], drone: pair number|null}; the
    // reply then carries the device's {pairs, channels}
    { op: 'song', args: { transpose: 'int?', routing: 'Routing?', tempo: 'number|null?', timeSig: 'string?',
      newBar: 'bool?', key: '{pc, minor}?', when: 'engine s?', inputs: '[{keyboard?, channel?}|null]?',
      outputs: '{slots?, drone?}?', midiOut: '(object|null)[]?' },
      reply: '{} | {pairs, channels} (outputs)',
      order: ['transpose', 'routing', 'tempo', 'timeSig', 'key', 'inputs', 'midiOut', 'outputs'],
      maps: ['setTranspose', 'setRouting', 'setTempo', 'setTimeSig', 'setKeyContext', 'setLayerInputs', 'setOutputs'] },
    { op: 'drone', args: { key: '{pc, minor, fade?}?', config: 'SongDrone?', files: '[{name, path}]?',
      when: 'engine s?' },
      reply: '{files?, changed?}',
      order: ['key', 'files', 'config'], maps: ['drone.setKey', 'drone.configure', 'drone.attachFiles'] },
    { op: 'play', args: { e: "'on'|'off'|'pedal'|'wheel'|'bend'|'swell'|'panic'|'fade'|'input'|'level'|'spot'", n: 'int?',
      vel: 'int?',
      touch: 'touch?',
      down: 'bool?', src: "'mod'|'expr'|'vol'|'virtual'?", value: 'number?', glide: 's?', x: 'number?', start: 'bool?',
        seconds: 's?', when: 'engine s?', from: '{port, keyboard?, channel?, slot?}?', fade: 's?',
        slot: 'int?', level: 'number?', cut: 'number?', room: 'number?', spot: 'int?', pos: '{az, el?, dist?, width?}?' },
      // from: KBD (D42, minor 6): on / off / pedal from one source (port = input id, keyboard = its name, channel
      // 1..16); without it the call is source-less, as before
      // fade: ATTACK (D72, minor 10, capability 'noteFade'): e 'on': this note's fade-in, 0..8 s
      // spot: SURROUND (D75, minor 11, 'surround'): e 'on': a plugin's note sits in that spot (0..15); e 'spot': the spot is
      // at `pos` (a sounding one glides there over `seconds`, 10 degrees a second at most)
      // level, slot, cut, seconds: ATTACK (D73, 'noteLevel'): e 'level'; without `level` the session is over
      // room: AFTERGLOW (D97, minor 15, 'noteRoom'): e 'level': more of those notes to the song's Room, 0..1
      reply: '{ok}', maps: ['noteOn', 'noteOff', 'sustain', 'modWheel', 'expression', 'volumeCC', 'setWheel',
        'pitchBend', 'swell',
        'allNotesOff', 'fadeOutAll', 'noteInput', 'pluginLevel', 'pluginSpot'] },
    { op: 'click', args: { action: "'start'|'stop'|'config'", countIn: 'int?', quietAfter: 'bool?', level: '0..1?',
      record: 'bool?',
      output: "'main'|'aux'|2|3|4|5|6|7|8?", when: 'engine s?' },  // OUT: a pair number
        reply: 'start {t0, downbeat}|null; stop {wasRunning}; config {output, auxAvailable}',
      maps: ['clickStart', 'clickStop', 'setClick'] },
    // polyphony: T00c / DECISIONS D1 (voices per slot, default 64; echoed by get state)
    // voiceLimit: DECISIONS D4 (total live voices across all slots, retiring channels included; 'auto' = the
    // profile's number, 0 = off; default 'auto'). The reply and get state echo the mode and the effective number
    // (voiceLimitEffective, 0 = off).
    // droneFreeze: DECISIONS D5 (T16): true (default) = the drone plays a frozen loop whenever lowResource is on (1.x),
    // false = always the live drone; the reply echoes it.
    // dynamicRange: T12 O1 / UIB (minor 4, capability 'dynamicRange'): settings.dynamicRange 1..6 (TOUCH D43),
    // absent = 1; how far the sampled instruments spread soft from loud (shared/touch-curve.js velocityDb); clamped
    // and rounded to 0.01 like validDynRange (non-finite = 1), kept for samplers built later; the reply and get state
    // echo the range.
    { op: 'config', args: { mono: 'bool?', lowResource: 'bool?', eqAudition: '{slot, mode}?',
      meters: '{rate?, slots?, rta?}?',
      midiClock: '{port: id|null}?', when: 'engine s?', polyphony: '32|64|128?',
      voiceLimit: "'auto'|128|256|512|0?", droneFreeze: 'bool?', dynamicRange: 'number?',
      surround: "'off'|'headphones'|'speakers'?", compOff: 'int[]?' },
      // compOff: OUTCOMP (D101, minor 16): output pairs 2..8 without the song's compressor; the whole list
      // surround: SURROUND (D75, minor 11); the reply says what plays (Mono output: off)
      reply: '{lowResource?, eqAudition?, polyphony?, voiceLimit?, voiceLimitEffective?, droneFreeze?, dynamicRange?, ' +
        'surround?}',
      maps: ['setMono', 'setLowResource', 'eqAudition', 'slotLevel/analyser subscriptions', 'setClockSink',
        'setDynamicRange', 'setPolyphony', 'setVoiceLimit', 'setDroneFreeze', 'setSurround', 'setCompOff'] },
    // param: CORE2B (minor 5, capability 'getParam'): the value the Model holds for `path` (PARAMS value space);
    // `value` absent = undefined (empty slot, unset optional row); a path outside the grammar = error unknown-param
    { op: 'get', args: { what: "'instruments'|'stats'|'devices'|'sampleStatus'|'state'|'param'", reload: 'bool?',
      patches: 'Patch[]?', path: 'ParamPath?' },
      reply: 'instruments [entry]; stats DebugStats; devices [{id, name, channels, default, sampleRates}]; ' +
          'sampleStatus {loaded, failed, first}; state EngineState (+ polyphony, voiceLimit, voiceLimitEffective: D1/D4; ' +
          'dynamicRange); param {path, value?}',
      maps: ['listInstruments', 'reloadManifests', '_debugStats', 'enumerateDevices', 'cache/registry reach-in',
        'getState', 'getParam'] },
    { op: 'midi', args: { action: "'listen'|'route'|'send'|'close'", ids: 'string[]?', on: 'bool?', learn: 'object?',
      pedalInvert: 'bool?',
      velocitySens: 'any?', touch: '{deviceName: spec}?', jitterFree: 'bool?', port: 'string?', data: 'int[]?',
        when: 'engine s?' },
      reply: '{ports?}', maps: ['Web MIDI access (midi.js adapter)', 'direct perform path', 'MIDI out'] },
    { op: 'rec', args: { action: "'start'|'stop'|'names'", dir: 'string?', filename: 'string?', bits: '16?',
      // STEMS (D78, minor 12, 'recParts'): each part in its own file; names what is set up, for the file names
      parts: 'bool?', names: '{song?, slots?: ({part, name}|null)[]}?' },
      reply: 'start {path, parts?}; stop {path, seconds, bytes} | {path, seconds, saving: true}, then rec {stopped}; ' +
        'names {done}', maps: ['recordTap', 'recorder.js'] },
    // SOUNDS (D71, minor 9, capability 'sounds'). file (from Swift only): what a ref plays, and whose it is; play / set:
    // one ref; stop: one ref, one owner's, or all; forget: an owner's run is over (its sounds stop, its files go)
    { op: 'sound', args: { action: "'file'|'play'|'set'|'stop'|'forget'", ref: 'string?', owner: 'string?',
      path: 'string?', frames: 'int?', loop: 'bool?', gain: 'number?', room: 'number?', fade: 's?', offset: 's?',
      pos: 'any?', secs: 's?' },  // pos: SURROUND (D75): {az, el?, dist?, width?} or 'around' (a loop, from all sides)
      reply: '{}; set {playing}', maps: ['pluginSound'] },
    // LEVELS (D112, minor 20, capability 'loudness'). An engine beside the one that plays renders the patch with these notes
    // ([at, note, length, velocity], s) and pedal ([at, 0|1]); BS.1770-4. One after another; no sound, nothing else moves
    { op: 'loudness', args: { action: "'measure'|'stop'", patch: 'Patch?', notes: 'any[]?', pedal: 'any[]?', tempo: 'number?',
      seconds: 'number?' },
      reply: 'measure {lufs?, peak?} (LUFS, dBFS; absent: nothing to hear) | {stopped: true}; stop {}',
      maps: ['songLoudness', 'stopLoudness'] },
  ],
  events: [
    { ev: 'state', data: '{state, sleep, latencyMs, sampleRate, deviceId, channels, bufferFrames, restarted?, ' +
      'wakeMs?, queued?}',
      maps: ['statechange', 'sleep', 'ctx.state', 'latencyMs', 'sleepState', 'clickOutputs'] },
    { ev: 'tick',
      data: '{t, frames, out:[peakL, peakR], slots?:[[peak, rms] x max(4, song slots), <= 16], rta?:base64, ' +
        'blockers, pedal, held, runtime:{wheel, modOwner, faded, swelling}, cpu, hostLatency?, stats?}',
      rate: 'config.meters.rate (default 30 Hz; 4 Hz with no meter subscribed; none while asleep)',
      maps: ['currentTime', 'analyserL/R', 'slotLevel', 'sleepBlockers', 'pedal', 'wheelValues', 'getRuntimeState',
        '_debugStats'] },
    { ev: 'notes', data: '{held:int[], chord?}', maps: ['notes', 'chord'] },
    { ev: 'wheel', data: '{source, value, hardware?, pickup?}', maps: ['wheel'] },
    { ev: 'load', data: "{phase:'slot'|'start'|'preload'|'instruments'|'samples', ...}", maps: ['loading', 'ready',
      'instruments', 'main.js Loading n/m'] },
    { ev: 'click', data: 'ClickState', maps: ['click', 'clickState'] },
    { ev: 'warn', data: '{message, code?, op?}', maps: ['warn'] },
    { ev: 'midi', data: "{type:'ports'|'msg'|'learned', ...}", maps: ['Web MIDI MIDIAccess (adapter)',
      'direct-path diversions'] },
    { ev: 'rec', data: "{state:'recording'|'stopped'|'error', path?, level?, seconds?, bytes?, files?, droppedFrames?, " +
        'message?}', maps: ['recorder events'] },
    { ev: 'sound', data: "{state:'ended'|'error', ref, message?} | {state:'stopped', reason:'panic'|'fade'}",
      maps: ['sound'] },
    { ev: 'ext', data: "{slot, instrument, source, state:'loading'|'ready'|'failed', reason?, ownLatency?} | " +
        '{slot, instrument, source, song, saved} | {live: int[]}', maps: ['ext'] },
  ],
  rta: 'base64 of Uint8[1024 x 2] (L then R), value = clamp(round(-dB*2), 0, 255) (0.5 dB steps), Blackman window ' +
      'fftSize 2048, smoothing 0.8 at the stream rate',
  shimLocal: ['getEqResponse', 'getSlotPlayRange', 'commit boolean', 'listInstruments (cached)', 'wheelValues',
    'getRuntimeState',
    'pedal', 'sleepBlockers', '_debugStats', 'slotLevel', 'clickState', 'analyserL/R facades', 'ctx facade',
      'applyRuntimeState (no-op)',
    'drone.cfg/key/files mirrors'],
};

/** Chromium-shaped behaviour (section 3.12). */
export const QUIRKS = [
  { id: 'Q1', what: 'input summing in hash-set order', native: 'none; compare at ~1e-5' },
  { id: 'Q2', what: 'setTargetAtTime never ends (12 tau snap)', native: 'exp approach + snap at 12 tau' },
  { id: 'Q3', what: 'cancelAndHoldAtTime does not anchor', native: 'ramps from the explicit from' },
  { id: 'Q4', what: 'equal-power fades as 16 linear segments', native: 'same polyline' },
  { id: 'Q5', what: 'biquad LP/HP Q in dB, shelves S=1, LP at Nyquist = bypass',
    native: 'Web Audio spec formulas, linear q' },
  { id: 'Q6', what: 'k-rate biquad/detune params', native: '128-frame quanta' },
  { id: 'Q7', what: 'ConvolverNode main-thread build; normalisation disabled',
    native: 'zero-latency partitioned conv, off-thread build' },
  { id: 'Q8', what: 'DynamicsCompressor kernel, lookahead, automatic makeup, engage dip',
    native: 'port the WebKit kernel (BSD) + makeup cancellation' },
  { id: 'Q9', what: 'DelayNode feedback cycle one quantum late', native: 'delay = time, no Q split' },
  { id: 'Q10', what: 'WaveShaper 4x oversampler latency', native: 'engage delay = real latency' },
  { id: 'Q11', what: 'oscillator a-rate frequency half-sample lag; phase runs before start in first quantum',
    native: 'audible result, drop compensations not needed' },
  { id: 'Q12', what: 'band-limited wavetable oscillators; linear-interp buffer repitch',
    native: 'parity choice (owner question 3)' },
  { id: 'Q13', what: 'decodeAudioData MP3 delay and resampling', native: 'own decoder + resampler; tolerance' },
  { id: 'Q14', what: 'AnalyserNode read-time windows and per-read smoothing',
    native: 'peak-since-last-tick; RTA at stream rate' },
  { id: 'Q15', what: 'idle-CPU workarounds', native: 'optional (owner question 7)' },
  { id: 'Q16', what: 'MediaElementSource pads', native: 'native streaming, same loop maths' },
  { id: 'Q17', what: 'timer callbacks (realtime late, offline quantised)',
    native: 'audio-thread timing; 128-frame quantised offline' },
];
