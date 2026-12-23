// Which output the Mac app plays on, and when it tries again (2.10, D101): a device that wasn't there, went away, comes
// back or stops after a sleep. No CoreAudio in here: RigAudio gives it the hooks, tests/plugins/output.swift fakes them.
//
//   - Wanted and nothing open: tried again when the target changes, and by a timer that slows down to one look every
//     `slowest` seconds. An event about something else (a microphone plugged in) opens nothing.
//   - Open: reopened only if an open now would come out on another device, or on the same one after it was replugged or
//     got other channels or another rate. So a device that is none of our business makes no gap in the sound.
//   - The core hears once that there is no sound, not at every try. While devices change hands there is a moment without
//     a default, or one whose device is gone: that is waited out before anything is said.
// Everything runs on one queue (RigAudio's).
import Foundation

final class RigOutputKeeper {
    /// The device an open would play on. `id` is CoreAudio's own number: a replugged interface gets a new one.
    struct Target: Equatable {
        var id: UInt32
        var channels: UInt32
        var rate: Double
    }

    struct Hooks {
        /// What an open would play on now; nil = the Mac has no output.
        var target: () -> Target?
        /// Opens it; nil = done, else why not.
        var open: () -> String?
        var close: () -> Void
        /// Callbacks of the open unit so far.
        var rendered: () -> UInt64
        /// No sound, in words.
        var say: (String) -> Void
        var after: (Double, @escaping () -> Void) -> Void
    }

    static let noOutput = "No sound output."
    static let first = 0.25
    static let slowest = 5.0

    private let hooks: Hooks
    private(set) var wanted = false
    private(set) var isOpen = false
    private var playingOn: Target?
    private var failedOn: Target?
    private var said = false
    private var tries = 0
    private var turn = 0 // a timer from before the last open, close or try does nothing

    init(_ hooks: Hooks) { self.hooks = hooks }

    func start() {
        wanted = true
        said = false
        tries = 0
        reopen()
    }

    func stop() {
        wanted = false
        close()
    }

    /// The Mac's devices or its default output changed.
    func devicesChanged() {
        guard wanted else { return }
        let now = hooks.target()
        if isOpen {
            if now != playingOn || now == nil { tries = 0; reopen() }
        } else if now != nil, now != failedOn {
            tries = 0
            reopen()
        }
    }

    /// The Mac woke up. CoreAudio starts its units again by itself; one that stays still is opened anew.
    func woke() {
        guard wanted else { return }
        guard isOpen else {
            tries = 0
            return reopen()
        }
        let mine = turn
        hooks.after(1) { [weak self] in
            guard let self, self.turn == mine else { return }
            let before = self.hooks.rendered()
            self.hooks.after(1) { [weak self] in
                guard let self, self.turn == mine, self.hooks.rendered() == before else { return }
                self.tries = 0
                self.reopen()
            }
        }
    }

    private func close() {
        turn += 1
        if isOpen { hooks.close() }
        isOpen = false
        playingOn = nil
        failedOn = nil
    }

    private func reopen() {
        close()
        let to = hooks.target()
        let why = to == nil ? Self.noOutput : hooks.open()
        guard let why else {
            isOpen = true
            playingOn = to
            said = false
            tries = 0
            return
        }
        failedOn = to
        tries += 1
        if !said, tries >= (to == nil ? 2 : 3) {
            said = true
            hooks.say(why)
        }
        let mine = turn
        hooks.after(min(Self.first * pow(2, Double(min(tries, 10) - 1)), Self.slowest)) { [weak self] in
            guard let self, self.turn == mine else { return }
            self.reopen()
        }
    }
}
