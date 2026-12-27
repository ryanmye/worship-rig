// PAUSEKEY (Rig 2.14.3, D116): while a plugin plays, Rig takes part in macOS's Now Playing: the play/pause key, the button on
// headphones, Control Center and the lock screen pause that plugin's music and start it again. macOS only. Made by
// RigHost.attachPlugins.
//
//   what plays       ─▶ RigPluginPanels.sounding (as the menu bar's card) ─▶ `heard` ─▶ RigNowPlaying (the rules, pure)
//   pause            ─▶ RigPluginPlay.fade / RigPluginSounds.fade ─▶ the page: {op:'fade'} for that one plugin; it hears
//                       play.stopped / sounds.stopped {reason: fade}: the user ended it. A plugin that waits for the player
//                       to finish hears it too (RigPluginPlay.rest), and stays quiet
//   play             ─▶ the Start button on the plugin's card (RigPluginPanels.press), only after the key's own pause
//   title, picture   ─▶ the label picked in the card's first choice (Ambient: the mood), the plugin's name, its icon.png
//
// Without a plugin that plays, or was paused by the key less than RigNowPlaying.keep ago, nothing of this is registered:
// the key is Music's, Spotify's, whoever's. No event tap and no permission: MPRemoteCommandCenter is the system's own way.
#if os(macOS)
import AppKit
import MediaPlayer

final class RigPluginNowPlaying: NSObject {
    private weak var panels: RigPluginPanels?
    private weak var play: RigPluginPlay?
    private weak var sounds: RigPluginSounds?
    private(set) var state = RigNowPlaying()
    /// Wall-clock seconds: the ten minutes also pass while the Mac sleeps.
    private var now: TimeInterval { Date().timeIntervalSince1970 }
    private var timer: DispatchWorkItem?
    private var timerAt: TimeInterval?

    /// What macOS was last told (nil: nothing, and nothing is registered).
    private(set) var told: Told?
    struct Told: Equatable {
        let id: String
        let title: String
        let artist: String
        let playing: Bool
    }
    /// The picture of the plugin it is about, drawn once and kept while it is; `key`: the plugin and its version.
    private var art: (key: String, picture: MPMediaItemArtwork?)?
    private var targets: [(MPRemoteCommand, Any)] = []
    private var peeking = false
    /// For the self-test.
    private(set) var stats: [String: Int] = [:]
    private func bump(_ k: String) { stats[k, default: 0] += 1 }

    init(panels: RigPluginPanels, play: RigPluginPlay, sounds: RigPluginSounds) {
        self.panels = panels
        self.play = play
        self.sounds = sounds
        super.init()
    }

    deinit { leave() }

    // MARK: what plays

    /// RigPluginPanels.sounding.
    func heard(_ id: String, on: Bool, why: String?) {
        let player = on && !state.knows(id) && RigPluginPlayer.button(panels?.items(id) ?? []) != nil
        let known = state.knows(id)
        guard known || player else { return }
        let next = state.heard(id, on: on, why: why, player: player || known, now: now)
        if on, !known || told?.id != id { panels?.peek(id) }
        render()
        switch next {
        case .nothing: break
        case .pause: pause()
        case .play: start()
        }
    }

    /// The plugin's run ended.
    func ended(_ id: String) {
        guard state.knows(id) else { return }
        state.ended(id)
        render()
    }

    /// Something on `id`'s panel changed.
    func changed(_ id: String) {
        guard told?.id == id else { return }
        render()
    }

    /// The user clicked or typed in `id`'s window, or pressed one of its exports: another mood, perhaps. Its panel may be
    /// hidden, so it is asked once, a moment later.
    func used(_ id: String) {
        guard told?.id == id, !peeking else { return }
        peeking = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self else { return }
            self.peeking = false
            if self.told?.id == id { self.panels?.peek(id) }
        }
    }

    // MARK: the key

    enum Key { case play, pause, toggle }

    /// A press of the key (or of the button in Control Center). False: there was nothing to do it to.
    @discardableResult
    func press(_ key: Key) -> Bool {
        bump("key")
        switch (key, state.show) {
        case (_, .off): return false
        case (.pause, .playing), (.toggle, .playing): pause()
        case (.play, .paused), (.toggle, .paused): start()
        case (.play, .playing), (.pause, .paused): break // it does already
        }
        return true
    }

    private func pause() {
        for (id, waits) in state.pause(now: now) {
            bump("pause")
            if waits {
                play?.rest(id)
                panels?.sounding(id, "fade") // the cards: it doesn't wait any more
                continue
            }
            let failed: (Bool) -> Void = { [weak self] ok in
                guard let self, !ok else { return }
                self.state.failed(id)
                self.render()
            }
            let a = play?.fade(id, secs: RigNowPlaying.fade, failed) == true
            let b = sounds?.fade(id, secs: RigNowPlaying.fade, failed) == true
            if !a && !b { state.failed(id) }
        }
        render()
    }

    private func start() {
        let unsure = state.unsure
        for id in state.play(now: now) {
            bump("play")
            if unsure { play?.rest(id) }
            guard let b = RigPluginPlayer.button(panels?.items(id) ?? []), panels?.press(id, b) == true else {
                state.ended(id)
                continue
            }
        }
        render()
    }

    // MARK: macOS

    private func render() {
        wait()
        let id: String, playing: Bool
        switch state.show {
        case .off: return leave()
        case .playing(let x): (id, playing) = (x, true)
        case .paused(let x): (id, playing) = (x, false)
        }
        guard let r = panels?.plugins?.runner(id) else { return leave() }
        let name = RigPluginText.display(r.plugin.manifest.name, max: RigPluginText.nameMax)
        let title = RigPluginPlayer.title(panels?.items(id) ?? []).map { RigPluginText.display($0, max: 60) } ?? ""
        let t = Told(id: id, title: title.isEmpty ? name : title, artist: title.isEmpty ? "" : name, playing: playing)
        let fresh = picture(r.plugin)
        guard t != told || fresh else { return }
        told = t
        join()
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: t.title,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyIsLiveStream: true, // it has no length and no place to jump to
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
        ]
        if !t.artist.isEmpty { info[MPMediaItemPropertyArtist] = t.artist }
        if let p = art?.picture { info[MPMediaItemPropertyArtwork] = p }
        let c = MPNowPlayingInfoCenter.default()
        c.nowPlayingInfo = info
        c.playbackState = playing ? .playing : .paused
        bump("told")
    }

    /// The plugin's own icon, or the plain picture: read, checked (its SHA-256 is the installed one) and drawn once. True when
    /// it is another one than before.
    private func picture(_ p: RigInstalledPlugin) -> Bool {
        let key = "\(p.id) \(p.files[RigPluginIcon.file] ?? "")"
        guard art?.key != key else { return false }
        let own = p.files[RigPluginIcon.file].flatMap {
            RigPluginFiles.readVerified(p.dir, RigPluginIcon.file, sha: $0, max: RigPluginIcon.maxBytes)
        }.flatMap(RigPluginIcon.image)
        bump(own == nil ? "plain" : "icon")
        let size = CGSize(width: RigPluginIcon.side, height: RigPluginIcon.side)
        let image = (own ?? RigPluginIcon.plain()).map { NSImage(cgImage: $0, size: size) }
        art = (key, image.map { i in MPMediaItemArtwork(boundsSize: size) { _ in i } })
        return true
    }

    /// Everything Now Playing has besides play and pause: off.
    private static func others(_ c: MPRemoteCommandCenter) -> [MPRemoteCommand] {
        [c.stopCommand, c.nextTrackCommand, c.previousTrackCommand, c.skipForwardCommand, c.skipBackwardCommand,
         c.seekForwardCommand, c.seekBackwardCommand, c.changePlaybackPositionCommand, c.changePlaybackRateCommand,
         c.changeRepeatModeCommand, c.changeShuffleModeCommand, c.ratingCommand, c.likeCommand, c.dislikeCommand,
         c.bookmarkCommand, c.enableLanguageOptionCommand, c.disableLanguageOptionCommand]
    }

    private func join() {
        guard targets.isEmpty else { return }
        bump("join")
        let c = MPRemoteCommandCenter.shared()
        for x in Self.others(c) { x.isEnabled = false }
        for (command, key) in [(c.playCommand, Key.play), (c.pauseCommand, .pause), (c.togglePlayPauseCommand, .toggle)] {
            command.isEnabled = true
            targets.append((command, command.addTarget { [weak self] _ in
                let act = { self?.press(key) == true }
                return (Thread.isMainThread ? act() : DispatchQueue.main.sync(execute: act)) ? .success : .noActionableNowPlayingItem
            }))
        }
    }

    /// Nothing of a plugin plays or waits for the key: the key is somebody else's.
    private func leave() {
        guard told != nil || !targets.isEmpty else { return }
        bump("leave")
        told = nil
        art = nil
        for (command, target) in targets {
            command.removeTarget(target)
            command.isEnabled = false
        }
        targets = []
        let c = MPNowPlayingInfoCenter.default()
        c.nowPlayingInfo = nil
        c.playbackState = .stopped
    }

    /// One timer, and only after the key's pause or play.
    private func wait() {
        guard state.look != timerAt else { return }
        timer?.cancel()
        timer = nil
        timerAt = state.look
        guard let at = timerAt else { return }
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.timerAt = nil
            self.state.expire(now: self.now)
            self.render()
        }
        timer = w
        DispatchQueue.main.asyncAfter(wallDeadline: .now() + max(0.1, at - now), execute: w)
    }
}
#endif
