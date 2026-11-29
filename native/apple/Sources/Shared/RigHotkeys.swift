// Global shortcuts (lane N8, NATIVE-GAPS §1d row "Global shortcuts"; docs/menubar-mode.md "Native side: global
// shortcuts"). macOS only; UNBUILT on Linux (compiled only by CI mac-check). Page side: app/js/native-shell/
// 60-hotkeys.js, which runs 1.x's state machine (global-hotkeys.js: states, pause, press-to-test, the master step);
// this file is only the OS part.
//
//   page hotkeysApply {accs, doc} ──▶ apply: unregister every hot key we hold, then RegisterEventHotKey each
//       ──▶ {states: ['ok' | 'taken' | 'invalid', …] (one per acc, in order), codes: [OSStatus…], held}
//   Carbon kEventHotKeyPressed (main thread) ──▶ deliver(acc) ──evaluateJavaScript──▶ __rigShell.hotkey(acc)
//       ──▶ the page's own bus (a command type back) ──▶ RigBus.afterLocalCommand (N7's pumps: the state follows at
//       once even while the window is closed in menu-bar mode)
//
// Carbon RegisterEventHotKey, not NSEvent monitors: it needs no Accessibility or Input Monitoring permission (the app
// is not sandboxed, and a sandboxed one may use it too), it swallows the combination (a monitor can only watch), and
// it is what Electron's globalShortcut uses on the Mac, so 1.x's behaviour carries over: another app's registration
// of the same combination is NOT reported (both get the press, L11-3 / L11-9: Settings' press-to-test is the answer).
// eventHotKeyExistsErr comes back for a combination this process already holds ([U] whether ever for another app's,
// NATIVE-GAPS §3 item 4; the self-test's `hotkeys-exists` reports what this macOS does); it maps to `taken`. Any other
// failure is `invalid` (macOS 15.0–15.1 refused ⌥-only and ⌥⇧-only combinations with -9868; R-4 already needs two of
// ⌃ ⌥ ⌘ or a function key, so only ⌥(⇧)+F-key could meet it).
//
// Keys are physical positions (kVK_ANSI_*), deliberately not the current layout's characters: Settings records a
// combination from KeyboardEvent.code (shared/hotkeys.js acceleratorFromEvent), which WebKit derives from this same
// virtual key code, so the key pressed when recording is the key registered on every layout (German, French, Dvorak
// …). UCKeyTranslate would map `]` to whatever key types `]` now (on a German layout none: it is ⌥6), and the
// shortcut would stop matching what was recorded. The one cost: Settings shows the US name (⌃⌥⌘]) where the key cap
// says ü or +. 1.x (Electron) did the same. F21–F24 and `Plus` have no Mac key: invalid.
//
// The swap is atomic on the main thread (no press can see half of it). Registrations belong to one document (`doc`,
// 60-hotkeys.js's token): after a main-frame commit the page is asked for its token, and when it is not the owner's
// (a reload, the crash page) everything is let go, so a page that never mirrors its settings again cannot leave keys
// swallowed system-wide. A WebContent crash lets go at once; quitting frees them with the process.
//
// Lifetime (Apple forum 806387: a Carbon handler calling into a freed SwiftUI-owned object): the event handler (a
// file-scope C function, rigHotkeysCarbonHandler) is installed once per process and never removed; it reaches the
// live RigHotkeys only through a static weak reference and the hot key ids it hands out, so no pointer to this
// object is ever stored in Carbon. Main thread only, like every shell feature (the RigFiles precedent: no actor
// annotations; the C callback hops to the main queue if it ever runs elsewhere). The router refuses every frame but
// rig://app's main frame (n8-skeptic S1, RigShellRouter.allowed).
#if os(macOS)
import AppKit
import Carbon.HIToolbox
import WebKit

final class RigHotkeys: NSObject, RigShellFeature {
    let methods: [String] = ["hotkeysApply"]
    weak var host: RigHost?

    /// 'WRHK': our hot keys' signature (EventHotKeyID.signature).
    static let signature: OSType = 0x5752_484B
    /// At most this many in one swap (1.x has 7 actions).
    static let maxCount = 16
    /// global-hotkeys.js ACC_RE: 1–80 of these characters.
    static let maxLength = 80
    private static let allowed: Set<Character> =
        Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-=[]\\;',./`")

    /// A parsed accelerator: a virtual key code and Carbon modifier bits.
    struct Combo: Equatable {
        let keyCode: UInt32
        let modifiers: UInt32
    }

    private struct Held {
        let acc: String
        let ref: EventHotKeyRef
    }

    /// The one instance the Carbon handler reaches.
    private static weak var active: RigHotkeys?
    private static var handlerInstalled = false
    private static var handlerRef: EventHandlerRef?

    private var held: [UInt32: Held] = [:]
    private var nextId: UInt32 = 1
    /// The document whose swap made the current registrations (60-hotkeys.js __rigShell.hotkeysDoc).
    private(set) var owner: String?
    /// Self-test: presses delivered (any way in), and the ones that came from Carbon.
    private(set) var presses = 0
    private(set) var carbonPresses = 0
    /// Self-test: each delivered press's accelerator and the page's answer (the command type, or nil).
    var onDeliveredForTest: ((String, String?) -> Void)?

    var heldCount: Int { held.count }

    deinit {
        for (_, h) in held { _ = UnregisterEventHotKey(h.ref) }
    }

    // MARK: JS -> Swift

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard m == "hotkeysApply" else { return reply(["error": "unknown method \(m)"], nil) }
        // n8-skeptic N1: a malformed swap lets go of the old one too, so nothing stays taken while the page (which
        // reads an error as "every candidate invalid, none held") thinks it is gone
        let bad: [String: Any] = ["error": "expected a list of accelerators", "held": 0]
        guard let list = body["accs"] as? [Any], list.count <= Self.maxCount else {
            releaseAll()
            return reply(bad, nil)
        }
        var accs: [String] = []
        for x in list {
            guard let s = x as? String, s.count <= Self.maxLength else {
                releaseAll()
                return reply(bad, nil)
            }
            accs.append(s)
        }
        let doc: String? = (body["doc"] as? String).flatMap { $0.count <= 64 ? $0 : nil }
        let result = apply(accs, doc: doc)
        if let err = result.error { return reply(["error": err, "held": held.count], nil) }
        let out: [String: Any] = ["states": result.states, "codes": result.codes, "held": held.count]
        reply(out, nil)
    }

    /// Replace every hot key we hold by `accs` (in order). The page decides off / none / paused / R-4 itself; this
    /// checks the shape and R-4 again (it never trusts the page: a plain `A` must not become a system-wide key).
    /// A combination already in this swap under another spelling (`Alt+Control+…` and `Control+Alt+…`) is `invalid`
    /// without asking Carbon (n8-skeptic N3: 1.x's one combination, one action; Carbon would answer `taken`, "another
    /// app", or let one press fire twice). `error`: the handler could not be installed (n8-skeptic N2): then nothing is
    /// registered, since a key registered without it would be swallowed system-wide and do nothing.
    func apply(_ accs: [String], doc: String?) -> (states: [String], codes: [Int], error: String?) {
        releaseAll()
        owner = doc
        if accs.isEmpty { return ([], [], nil) }
        guard Self.installHandler() else {
            return ([], [], "the hot key handler is not installed (InstallEventHandler \(Self.handlerStatus))")
        }
        Self.active = self
        var states: [String] = []
        var codes: [Int] = []
        var seen: [Combo] = []
        for acc in accs {
            guard let combo = Self.parse(acc), !seen.contains(combo) else {
                states.append("invalid")
                codes.append(0)
                continue
            }
            seen.append(combo)
            let r: (state: String, status: OSStatus) = register(acc, combo)
            states.append(r.state)
            codes.append(Int(r.status))
        }
        return (states, codes, nil)
    }

    /// Self-test only (`hotkeys-exists`): register `acc` on top of what is held, past the swap's own repeat check, so
    /// Carbon answers a repeat itself. The state, or nil when it does not parse.
    func registerRawForTest(_ acc: String) -> (state: String, status: Int)? {
        guard Self.installHandler(), let combo = Self.parse(acc) else { return nil }
        let r: (state: String, status: OSStatus) = register(acc, combo)
        return (r.state, Int(r.status))
    }

    private func register(_ acc: String, _ combo: Combo) -> (state: String, status: OSStatus) {
        let id: UInt32 = nextId
        nextId = nextId == UInt32.max ? 1 : nextId + 1
        var ref: EventHotKeyRef?
        let hkID = EventHotKeyID(signature: Self.signature, id: id)
        let st: OSStatus = RegisterEventHotKey(combo.keyCode, combo.modifiers, hkID, GetEventDispatcherTarget(), 0,
                                               &ref)
        if st == OSStatus(noErr), let r = ref {
            held[id] = Held(acc: acc, ref: r)
            return ("ok", st)
        }
        if st == OSStatus(eventHotKeyExistsErr) { return ("taken", st) }
        NSLog("rig hotkeys: RegisterEventHotKey %@ failed: %ld", acc, Int(st))
        return ("invalid", st)
    }

    /// Let go of every hot key (off, the swap's first half, a WebContent crash, another document).
    func releaseAll() {
        for (_, h) in held { _ = UnregisterEventHotKey(h.ref) }
        held.removeAll()
        owner = nil
    }

    /// RigHost.pageDidCommit: keep the registrations only if the committed document is the one that made them (its
    /// swap can arrive before the commit callback; NMA review O5's note on didCommit ordering).
    func pageCommitted() {
        checkOwner(retry: true)
    }

    /// Release only on an answer that is not the owner's token (null: no shell, the crash page). n8-skeptic N4: a
    /// failed call (a second navigation, an interrupted load) says nothing about the document: asked once more, then
    /// the keys are kept; the page's next swap replaces them anyway.
    private func checkOwner(retry: Bool) {
        guard !held.isEmpty else { return }
        guard let wv = host?.webView else { return releaseAll() }
        wv.evaluateJavaScript("(window.__rigShell && window.__rigShell.hotkeysDoc) || null") { [weak self] r, error in
            guard let self else { return }
            if error != nil {
                if retry {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                        self?.checkOwner(retry: false)
                    }
                }
                return
            }
            let doc: String? = r as? String
            if doc == nil || doc != self.owner { self.releaseAll() }
        }
    }

    /// RigHost.webContentDidTerminate: the page that owned them is gone.
    func pageGone() {
        releaseAll()
    }

    // MARK: presses

    /// The last InstallEventHandler status (0 once installed).
    private static var handlerStatus: Int = 0

    /// Installs the process-wide handler once (rigHotkeysCarbonHandler, file scope). @returns whether it is installed.
    private static func installHandler() -> Bool {
        if handlerInstalled { return true }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let st: OSStatus = InstallEventHandler(GetEventDispatcherTarget(), rigHotkeysCarbonHandler, 1, &spec, nil,
                                               &handlerRef)
        handlerStatus = Int(st)
        handlerInstalled = st == OSStatus(noErr)
        if !handlerInstalled { NSLog("rig hotkeys: InstallEventHandler failed: %ld", Int(st)) }
        return handlerInstalled
    }

    /// The handler's body (rigHotkeysCarbonHandler calls it; fileprivate for that).
    fileprivate static func handleCarbon(_ event: EventRef?) -> OSStatus {
        guard let event else { return OSStatus(eventNotHandledErr) }
        var hk = EventHotKeyID()
        // CI 23ccee3: ByteCount (MacTypes) is not visible through Carbon.HIToolbox in Swift; the parameter is an Int
        let size: Int = MemoryLayout<EventHotKeyID>.size
        let st: OSStatus = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                             EventParamType(typeEventHotKeyID), nil, size, nil, &hk)
        guard st == OSStatus(noErr), hk.signature == signature else { return OSStatus(eventNotHandledErr) }
        let id: UInt32 = hk.id
        if Thread.isMainThread {
            active?.pressed(id)
        } else {
            DispatchQueue.main.async { RigHotkeys.active?.pressed(id) }
        }
        return OSStatus(noErr)
    }

    private func pressed(_ id: UInt32) {
        guard let h = held[id] else { return }
        carbonPresses += 1
        deliver(h.acc)
    }

    /// A press of `acc` into the page (also the self-test's way in). evaluateJavaScript, not a page timer: it runs at
    /// once in a hidden, throttled page (finding 9).
    func deliver(_ acc: String) {
        presses += 1
        guard let wv = host?.webView else { return }
        let js = "window.__rigShell && window.__rigShell.hotkey ? window.__rigShell.hotkey(\(RigBus.jsString(acc))) "
            + ": null"
        wv.evaluateJavaScript(js) { [weak self] r, error in
            if let error { NSLog("rig hotkeys: press failed: %@", error.localizedDescription) }
            let type: String? = r as? String
            self?.onDeliveredForTest?(acc, type)
            if type != nil { self?.host?.bus.afterLocalCommand?() }
        }
    }

    // MARK: accelerators

    private static let control: UInt32 = UInt32(controlKey)
    private static let option: UInt32 = UInt32(optionKey)
    private static let shift: UInt32 = UInt32(shiftKey)
    private static let command: UInt32 = UInt32(cmdKey)

    /// Electron's modifier spellings (global-hotkeys.js STRONG_MODS plus Shift). CommandOrControl is ⌘ on the Mac.
    private static let modifierBits: [String: UInt32] = [
        "control": control, "ctrl": control, "alt": option, "option": option, "shift": shift,
        "command": command, "cmd": command, "super": command, "meta": command,
        "commandorcontrol": command, "cmdorctrl": command,
    ]

    /// Every key shared/hotkeys.js canonicalKey accepts that a Mac keyboard has, lower-cased → the key's position
    /// (test/unit/native-shell/hotkeys.test.mjs reads this table: it must stay one `"name": kVK_…,` entry per key).
    static let keyCodes: [String: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
        "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
        "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
        "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
        "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
        "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5,
        "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7,
        "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12, "f13": kVK_F13, "f14": kVK_F14,
        "f15": kVK_F15, "f16": kVK_F16, "f17": kVK_F17, "f18": kVK_F18, "f19": kVK_F19, "f20": kVK_F20,
        "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket,
        "\\": kVK_ANSI_Backslash, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, ",": kVK_ANSI_Comma,
        ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash, "`": kVK_ANSI_Grave,
        "space": kVK_Space, "tab": kVK_Tab, "backspace": kVK_Delete, "delete": kVK_ForwardDelete,
        "insert": kVK_Help, "return": kVK_Return, "enter": kVK_Return, "escape": kVK_Escape, "esc": kVK_Escape,
        "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow,
        "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
    ]

    private static let functionKeys: Set<Int> = [
        kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12, kVK_F13,
        kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
    ]

    /// An Electron accelerator → its combination, or nil: the wrong shape (ACC_RE, modifiers after the key, a
    /// repeated modifier, two keys, no key), a key the Mac has none of, or not strong (v11-decisions R-4: a function
    /// key, or two different ones of ⌃ ⌥ ⌘).
    static func parse(_ acc: String) -> Combo? {
        guard !acc.isEmpty, acc.count <= maxLength else { return nil }
        guard acc.allSatisfy({ allowed.contains($0) }) else { return nil }
        let parts: [String] = acc.split(separator: "+", omittingEmptySubsequences: false).map { String($0) }
        var mods: UInt32 = 0
        var key: Int?
        for part in parts {
            let low: String = part.lowercased()
            if let bit = modifierBits[low] {
                if key != nil { return nil }
                if mods & bit != 0 { return nil }
                mods |= bit
                continue
            }
            if key != nil { return nil }
            guard let code = keyCodes[low] else { return nil }
            key = code
        }
        guard let k = key else { return nil }
        let strongBits: [UInt32] = [control, option, command]
        let strong: Int = strongBits.filter { mods & $0 != 0 }.count
        let isFunction: Bool = functionKeys.contains(k)
        guard isFunction || strong >= 2 else { return nil }
        return Combo(keyCode: UInt32(k), modifiers: mods)
    }

    // MARK: self-test

    /// Fixed parse cases (the self-test's `hotkeys` step): the failures, or [] when every case holds.
    static func parseFailures() -> [String] {
        let cos: UInt32 = control | option | command
        let cosh: UInt32 = control | option | shift
        let co: UInt32 = command | option
        let cc: UInt32 = control | command
        let cases: [(String, Combo?)] = [
            ("Control+Alt+Command+]", Combo(keyCode: UInt32(kVK_ANSI_RightBracket), modifiers: cos)),
            ("Control+Alt+Command+-", Combo(keyCode: UInt32(kVK_ANSI_Minus), modifiers: cos)),
            ("Ctrl+Option+Cmd+P", Combo(keyCode: UInt32(kVK_ANSI_P), modifiers: cos)),
            ("control+alt+shift+f9", Combo(keyCode: UInt32(kVK_F9), modifiers: cosh)),
            ("F13", Combo(keyCode: UInt32(kVK_F13), modifiers: 0)),
            ("CmdOrCtrl+Alt+Right", Combo(keyCode: UInt32(kVK_RightArrow), modifiers: co)),
            ("Control+Command+\\", Combo(keyCode: UInt32(kVK_ANSI_Backslash), modifiers: cc)),
            ("A", nil), ("Shift+Command+A", nil), ("Control+Alt+Banana", nil), ("Command+Cmd+Q", nil),
            ("Control+Alt+Command+", nil), ("Control+A+Alt", nil), ("F21", nil), ("Control+Alt+Plus", nil),
            ("Control+Alt+Command+ü", nil), ("", nil),
        ]
        var bad: [String] = []
        for (acc, want) in cases where parse(acc) != want {
            bad.append(acc)
        }
        return bad
    }

    /// Self-test only: post `acc` as a key down / up at the HID tap. nil when this process may not post events
    /// (CGPreflightPostEventAccess: Accessibility; never asked for here), else whether both events were made.
    func synthesizeForTest(_ acc: String) -> Bool? {
        guard CGPreflightPostEventAccess() else { return nil }
        guard let combo = Self.parse(acc) else { return false }
        var flags: CGEventFlags = []
        if combo.modifiers & Self.control != 0 { flags.insert(.maskControl) }
        if combo.modifiers & Self.option != 0 { flags.insert(.maskAlternate) }
        if combo.modifiers & Self.shift != 0 { flags.insert(.maskShift) }
        if combo.modifiers & Self.command != 0 { flags.insert(.maskCommand) }
        let src = CGEventSource(stateID: .hidSystemState)
        let code = CGKeyCode(combo.keyCode)
        guard let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false) else { return false }
        down.flags = flags
        up.flags = flags
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        return true
    }
}

/// The Carbon kEventHotKeyPressed handler: a file-scope function with the C signature (soffes/HotKey's form, so no
/// closure has to become a @convention(c) pointer). It is installed with no context pointer:
/// RigHotkeys.handleCarbon reaches the live object through its static weak reference only.
private func rigHotkeysCarbonHandler(_ next: EventHandlerCallRef?, _ event: EventRef?,
                                     _ context: UnsafeMutableRawPointer?) -> OSStatus {
    return RigHotkeys.handleCarbon(event)
}
#endif
