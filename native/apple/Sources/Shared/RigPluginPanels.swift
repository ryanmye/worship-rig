// PANELS (Rig 2.2, plugin API 1.1; rigbuild/playnotes/PANEL.md): a plugin's tab in Perform's sidebar, between the
// plugin's runner and the main page. macOS only. UNBUILT on Linux (compiled by mac-check). Made by RigHost.attachPlugins
// after PL3 / PL7 (it chains their runEvent).
//
//   panel.set / panel.update  ─▶ RigPluginSession (permission `panel`, its §12 bucket, RigPluginPanel's checks: the
//                                session keeps the cleaned items) ─▶ here (extraMethods) ─▶ the main page:
//                                __rigShell.pluginPanel(id, {op:'set', items} | {op:'update', item})
//                                (app/js/plugin-panels.js draws them as a sidebar module)
//   settings.set {values}     ─▶ the session (permission `panel`, 4/s, RigPluginPanelModel.checkSettings) ─▶ here:
//                                RigPluginForm.merge over the stored values, stored, Settings › Plugins redraws
//                                (RigPlugins.changed), and the plugin gets settings.changed
//   the user's input          ◀─ rigShell `pluginPanelInput {id, item, value}` ─▶ the session (the item as it stands,
//                                30/s) ─▶ event panel.input to the plugin
//   shown / hidden            ◀─ rigShell `pluginPanelShown {id, shown}` ─▶ event panel.shown (and at each run's
//                                start, with the last state the page told)
//   the tabs                  ─▶ __rigShell.pluginPanels(list) whenever it changes: every enabled plugin with a panel,
//                                its title, name and run state, and whether Start can start it (RigPluginPanelTab);
//                                rigShell `pluginPanels` answers the same list with each running plugin's items (a
//                                page that loads or reloads asks once); `pluginPanelStart {id}` is the tab's Start
//
// PLUGCARD (Rig 2.6, D81): while a plugin plays by itself, the menu-bar popover has a card of it. RigPluginPlay and
// RigPluginSounds say what plays (`sounding`), RigMenuBar when the popover opens and closes (`popover`), and while it is
// open the cards go to it (`cardsJSON`, pushed by RigMenuBar.pushCards; the items are RigPluginCard.pick's). Its page
// sends the user's input back (`card`): only for a plugin listed there, only on an item of its card, and then exactly as
// input on the panel. The plugin's panel counts as shown while its card shows (a plugin may send no updates to a hidden
// one). Closed, only the list of what plays is kept.
//
// PHONECARD (Rig 2.7, D92): the same card on the phones of both remotes. The server (rig_remote, native) checks who may and
// how often; its messages come through RigBus to `phone`, and what phones may see goes back by `publishPhones`: nothing
// while no plugin plays and no phone has a card open. A phone's input goes to the plugin as the panel's does but never as
// the user's own (RigPluginSession.phoneInput), and its Start doesn't forgive a plugin that keeps crashing.
//
// PAUSEKEY (Rig 2.14.3, D116): RigPluginNowPlaying hears the same of what plays, for the Mac's play/pause key; it reads the
// plugin's name for what plays off its card and starts it again with the card's Start button (`press`).
#if os(macOS)
import AppKit
import Foundation
import WebKit

final class RigPluginPanels: NSObject, RigShellFeature {
    let methods: [String] = ["pluginPanels", "pluginPanelInput", "pluginPanelShown", "pluginPanelStart"]
    weak var plugins: RigPlugins?
    private let clock0 = Date()
    private var now: TimeInterval { Date().timeIntervalSince(clock0) }
    /// The page's last word on whether each plugin's panel shows (plugin id → shown).
    private var shown: [String: Bool] = [:]
    /// PLUGCARD
    private(set) var cards = RigPluginCards()
    /// The plugin whose card the popover shows now.
    private var cardShown: String?
    /// The number of the popover's last input: its page keeps what the user did until the cards have seen it.
    private var cardAck = 0
    private var cardsSent = ""
    private var cardsPending = false
    /// PHONECARD
    private(set) var phones = RigPhoneCards()
    private var phonesSent = ""
    private var phonesPending = false
    /// [id, title, name] of `phones.able`.
    private var phoneNames: [[String]] = []
    /// PAUSEKEY (D116)
    weak var nowPlaying: RigPluginNowPlaying?
    /// The list last pushed (so an unchanged list costs the page nothing).
    private var pushed: [[String: Any]]?
    private var pushPending = false
    /// For the self-test and the log.
    private(set) var stats: [String: Int] = [:]
    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }

    static let panelMethods = ["panel.set", "panel.update", "settings.set"]

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        attach(plugins)
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
        ws.addObserver(self, selector: #selector(didWake), name: NSWorkspace.didWakeNotification, object: nil)
    }

    deinit { NSWorkspace.shared.notificationCenter.removeObserver(self) }

    private func attach(_ p: RigPlugins) {
        for m in Self.panelMethods {
            p.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
        let events = p.runEvent
        p.runEvent = { [weak self] r, name in
            events?(r, name)
            self?.runEvent(r, name)
        }
        let changed = p.onChanged
        p.onChanged = { [weak self] in
            changed?()
            self?.listChanged()
        }
    }

    // MARK: plugin → page

    /// The session checked the call already (and kept the cleaned items); this carries it to the page.
    private func call(_ r: RigPluginRunner, _ method: String, _ args: [String: Any],
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard let s = r.session else { return done(.failure(RigPluginCallError(code: "stopped", message: "stopped"))) }
        switch method {
        case "panel.set":
            bump("set")
            page(r.id, ["op": "set", "items": s.panel.items ?? []])
            cardChanged(r.id)
            done(.success(NSNull()))
        case "panel.update":
            bump("update")
            guard let id = args["id"] as? String, let item = Self.find(id, in: s.panel.items ?? []) else {
                return done(.failure(RigPluginCallError(code: "invalid", message: "panel.update: no such item")))
            }
            page(r.id, ["op": "update", "item": item])
            cardChanged(r.id)
            done(.success(NSNull()))
        case "settings.set":
            bump("settings")
            guard let pl = plugins else { return done(.failure(RigPluginCallError(code: "failed", message: "no host"))) }
            switch RigPluginPanelModel.checkSettings(args, r.plugin.manifest) {
            case .failure(let e):
                done(.failure(RigPluginCallError(code: e.code, message: e.message)))
            case .success(let v):
                let res = pl.saveSettings(r.id, values: v.set, secrets: [:], unset: v.unset)
                if res["ok"] as? Bool == true {
                    done(.success(NSNull()))
                } else {
                    let why = res["error"] as? String ?? "failed"
                    done(.failure(RigPluginCallError(code: "invalid", message: "settings.set: \(why)")))
                }
            }
        default:
            done(.failure(RigPluginCallError(code: "unknown-method", message: method)))
        }
    }

    static func find(_ id: String, in items: [[String: Any]]) -> [String: Any]? {
        RigPluginPanelModel.flat(items).first { $0["id"] as? String == id }
    }

    private func page(_ id: String, _ msg: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(msg) else { return }
        plugins?.host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginPanel === 'function') s.pluginPanel(id, msg);",
            arguments: ["id": id, "msg": msg], in: nil, in: .page, completionHandler: nil)
    }

    private func runEvent(_ r: RigPluginRunner, _ name: String) {
        if name == "ready", let s = r.session, let ev = s.panelShown(isShown(r.id)) { r.deliver(ev) }
        if ["stopping", "stopped", "failed", "suspended", "restarting"].contains(name) {
            cards.heard(r.id, on: false, why: "ended")
            phones.heard(r.id, on: false, why: "ended")
            nowPlaying?.ended(r.id)
        }
        cardChanged(r.id)
        listChanged()
    }

    // MARK: the tabs

    /// Every enabled plugin with a panel, as the page draws its tab.
    func list() -> [[String: Any]] {
        guard let pl = plugins else { return [] }
        return pl.store.list(rigVersion: pl.rigVersion).compactMap { p -> [String: Any]? in
            p.manifest.panelTitle == nil || !p.enabled ? nil : tab(p, pl.runner(p.id))
        }.sorted { ($0["id"] as? String ?? "") < ($1["id"] as? String ?? "") }
    }

    /// A plugin's tab (or its card's part of the switch: a plugin without a panel goes by its name); nil once it is
    /// disabled.
    private func tab(_ p: RigInstalledPlugin, _ r: RigPluginRunner?) -> [String: Any]? {
        guard let pl = plugins, pl.store.isEnabled(p.id) else { return nil }
        let info = r?.state == .running
            ? RigPluginPanelTab.Info(state: "running", canStart: false, why: "")
            : RigPluginPanelTab.info(run: r?.state, kind: p.manifest.kind, blocked: pl.blocked(p),
                                     paused: pl.paused, missing: pl.missingSettings(p),
                                     approved: pl.notApproved(p) == nil)
        let title = p.manifest.panelTitle ?? p.manifest.name
        return ["id": p.id, "title": RigPluginText.display(title, max: RigPluginPanelRules.titleMax),
                "name": RigPluginText.display(p.manifest.name, max: RigPluginText.nameMax),
                "state": info.state, "canStart": info.canStart, "why": info.why,
                // WINDOW (API 1.2): its window's title ("" without one): the tab's header has Open window
                "window": p.manifest.window.map { RigPluginText.display($0.title, max: 24) } ?? ""]
    }

    /// Something changed (a run's state, an install, Enable, Remove, Pause all): the list goes to the page if it differs,
    /// at most every 0.1 s.
    private func listChanged() {
        guard !pushPending else { return }
        pushPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            guard let self else { return }
            self.pushPending = false
            self.phonesAble()
            let l = self.list()
            if let p = self.pushed, NSArray(array: p).isEqual(to: l) { return }
            self.pushed = l
            self.plugins?.host?.webView.callAsyncJavaScript(
                "const s = window.__rigShell; if (s && typeof s.pluginPanels === 'function') s.pluginPanels(list);",
                arguments: ["list": l], in: nil, in: .page, completionHandler: nil)
        }
    }

    // MARK: the popover's cards (PLUGCARD)

    /// RigPluginPlay / RigPluginSounds: `id`'s session or sounds began or ended (`why`: Rig's reason for an end).
    func sounding(_ id: String, _ why: String?) {
        let on = plugins?.host?.pluginPlay?.playing[id] != nil
            || plugins?.host?.pluginSounds?.playing[id]?.ids.isEmpty == false
        cards.heard(id, on: on, why: why)
        phones.heard(id, on: on, why: why)
        cardChanged()
        phonesChanged()
        nowPlaying?.heard(id, on: on, why: why)
    }

    // MARK: the Mac's play/pause key (PAUSEKEY)

    /// `id`'s panel as the plugin last sent it (nil: it isn't running).
    func items(_ id: String) -> [[String: Any]]? {
        guard let r = plugins?.runner(id), r.state == .running else { return nil }
        return r.session?.panel.items
    }

    /// A plugin may send no updates to a panel nobody sees. It is told that the panel shows, and at once that it doesn't: what
    /// changed meanwhile comes, once, and nothing after it.
    func peek(_ id: String) {
        guard !isShown(id), let r = plugins?.runner(id), r.state == .running, let s = r.session,
              let on = s.panelShown(true), let off = s.panelShown(false) else { return }
        bump("peek")
        r.deliver(on)
        r.deliver(off)
    }

    /// The key pressed a button of the plugin's card. As a phone's press, it isn't the user's input in Rig: the plugin's
    /// window stays closed.
    func press(_ id: String, _ item: String) -> Bool {
        guard let r = plugins?.runner(id), r.state == .running, let s = r.session,
              let ev = s.panelInput(item, nil, now: now) else { return false }
        r.deliver(ev)
        cardChanged(id)
        return true
    }

    /// The popover opened or closed.
    func popover(_ open: Bool) {
        cards.popover(open)
        if open {
            cardsSent = ""
            pushCards()
        } else {
            setCardShown(nil)
        }
    }

    private func isShown(_ id: String) -> Bool { shown[id] == true || cardShown == id || phones.open.contains(id) }

    /// panel.shown to the plugin when `change` made its panel (tab or card) appear or go.
    private func showing(_ id: String, _ change: () -> Void) {
        let was = isShown(id)
        change()
        let on = isShown(id)
        if was != on, let r = plugins?.runner(id), r.state == .running, let ev = r.session?.panelShown(on) {
            r.deliver(ev)
        }
    }

    private func setCardShown(_ id: String?) {
        guard id != cardShown else { return }
        if let old = cardShown { showing(old) { cardShown = nil } }
        if let id { showing(id) { cardShown = id } }
    }

    /// The cards for the popover's page: {open, ack, list: [a tab's fields, play, items]}.
    func cardsJSON() -> String? {
        let l: [[String: Any]] = cards.shown.compactMap { c in
            // a plugin that has played has a runner until it is removed
            guard let pl = plugins, let r = pl.runner(c.id) else { return nil }
            guard var t = tab(r.plugin, r) else { return nil }
            t["play"] = c.play.rawValue
            if r.state == .running, let it = r.session?.panel.items { t["items"] = RigPluginCard.pick(it) }
            return t
        }
        let m: [String: Any] = ["open": cards.opens, "ack": cardAck, "list": l]
        guard let d = try? JSONSerialization.data(withJSONObject: m, options: [.sortedKeys]) else { return nil }
        return String(decoding: d, as: UTF8.self)
    }

    private func pushCards() {
        guard cards.isOpen, let json = cardsJSON(), json != cardsSent else { return }
        cardsSent = json
        bump("cards")
        plugins?.host?.menuBar.pushCards(json)
    }

    /// Something on `id`'s card may have changed (nil: on the list): to an open popover, at most every 50 ms.
    private func cardChanged(_ id: String? = nil) {
        if id == nil || phones.open.contains(id!) { phonesChanged() }
        if let id { nowPlaying?.changed(id) }
        guard cards.isOpen, !cardsPending, id == nil || cards.list.contains(where: { $0.id == id }) else { return }
        cardsPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            self?.cardsPending = false
            self?.pushCards()
        }
    }

    /// The popover's page (RigMenuBar's miniPlugin): {do: shown | input | start | stop, id, item, value, n}.
    func card(_ body: [String: Any]) -> Bool {
        let id = body["id"] as? String ?? ""
        let known = cards.shown.contains { $0.id == id }
        switch body["do"] as? String {
        case "shown":
            setCardShown(known ? id : nil)
            return known || id.isEmpty
        case "input":
            if let n = (body["n"] as? NSNumber)?.intValue, n >= 0 { cardAck = n }
            defer { cardChanged() } // refused or not: the page hears what stands
            guard known, let item = body["item"] as? String, let r = plugins?.runner(id),
                  RigPluginCard.pick(r.session?.panel.items ?? []).contains(where: { $0["id"] as? String == item }),
                  input(id, item, body["value"]) else { return false }
            // the tab in Rig's window shows it too
            if let it = Self.find(item, in: r.session?.panel.items ?? []) { page(id, ["op": "update", "item": it]) }
            return true
        case "start":
            guard known, let pl = plugins else { return false }
            let ok = pl.start(id, user: true) == nil
            listChanged()
            cardChanged()
            return ok
        case "stop":
            guard known, let pl = plugins, pl.runner(id)?.state == .running else { return false }
            pl.stop(id, reason: RigPluginStopReason.user)
            return true
        default:
            return false
        }
    }

    // MARK: the phones' cards (PHONECARD)

    /// The enabled plugins that make sound: what a phone may open while nothing plays.
    private func phonesAble() {
        guard let pl = plugins else { return }
        let l = pl.store.list(rigVersion: pl.rigVersion).filter {
            $0.enabled && ($0.manifest.permissions["play"] != nil || $0.manifest.permissions["sounds"] != nil)
        }.sorted { ($0.manifest.name, $0.id) < ($1.manifest.name, $1.id) }
        let names = l.compactMap { p in tab(p, pl.runner(p.id)).map { [p.id, $0["title"] as! String, $0["name"] as! String] } }
        guard names != phoneNames else { return }
        phoneNames = names
        phones.setAble(names.map { $0[0] })
        phonesChanged()
    }

    /// What phones may see, as rig_remote_publish_plugins takes it.
    func phonesJSON() -> String? {
        guard let pl = plugins else { return nil }
        func tabOf(_ id: String) -> [String: Any]? {
            if let r = pl.runner(id) { return tab(r.plugin, r) }
            guard case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion) else { return nil }
            return tab(p, nil)
        }
        var list: [[String: Any]] = phones.list.compactMap { c in
            guard var t = tabOf(c.id) else { return nil }
            t.removeValue(forKey: "window") // Open window is the Mac's
            t["play"] = c.play.rawValue
            if c.open {
                let r = pl.runner(c.id)
                t["items"] = r?.state == .running ? RigPluginCard.pick(r?.session?.panel.items ?? []) : [[String: Any]]()
            }
            return t
        }
        list += phones.gone.map { ["id": $0, "state": "gone"] }
        let can = phones.can.compactMap { id in
            phoneNames.first { $0[0] == id }.map { ["id": id, "title": $0[1], "name": $0[2]] }
        }
        var m: [String: Any] = ["ack": phones.ack, "list": list, "can": can]
        if phones.asleep { m["asleep"] = true }
        guard let d = try? JSONSerialization.data(withJSONObject: m, options: [.sortedKeys]) else { return nil }
        return String(decoding: d, as: UTF8.self)
    }

    private func publishPhones() {
        guard let bus = plugins?.host?.bus, bus.running, let json = phonesJSON(), json != phonesSent else { return }
        phonesSent = json
        bump("phones")
        bus.publishPlugins(json)
    }

    /// Something the phones see may have changed: to the server, at most every 0.1 s (nothing while the remote is off).
    private func phonesChanged() {
        guard plugins?.host?.bus.running == true, !phonesPending else { return }
        phonesPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            self?.phonesPending = false
            self?.publishPhones()
        }
    }

    /// RigBus: the remote's server started (it knows nothing yet) or stopped (no phone has a card open any more).
    func remoteChanged() {
        setPhonesOpen([])
        phones.reset()
        phonesSent = ""
        phonesAble()
        publishPhones()
    }

    private func setPhonesOpen(_ ids: [String]) {
        let was = phones.open
        for id in was where !ids.contains(id) { showing(id) { phones.setOpen(phones.open.filter { $0 != id }) } }
        for id in ids where !was.contains(id) { showing(id) { phones.setOpen(phones.open + [id]) } }
    }

    /// A phone's message (RigBus, from the server: rig_remote_plugin_fn). False: nothing came of it.
    @discardableResult
    func phone(_ json: String) -> Bool {
        guard let m = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
              let what = m["do"] as? String else { return false }
        if what == "open" {
            setPhonesOpen(m["ids"] as? [String] ?? [])
            publishPhones() // the phone that just opened it waits for this
            return true
        }
        if let n = (m["n"] as? NSNumber)?.intValue { phones.saw(n) }
        defer { phonesChanged() } // refused or not: the phones hear what stands
        guard let id = m["id"] as? String, phones.knows(id), let pl = plugins else { return false }
        bump("phone")
        switch what {
        case "input":
            guard let item = m["item"] as? String, let r = pl.runner(id), r.state == .running, let s = r.session,
                  let ev = s.phoneInput(item, m["value"], seen: m["seen"], now: now) else { return false }
            nowPlaying?.touched(id)
            r.deliver(ev)
            if let it = Self.find(item, in: s.panel.items ?? []) { page(id, ["op": "update", "item": it]) }
            cardChanged(id)
            return true
        case "start":
            let ok = pl.start(id, user: false) == nil
            listChanged()
            return ok
        case "stop":
            guard pl.runner(id)?.state == .running else { return false }
            pl.stop(id, reason: RigPluginStopReason.user)
            return true
        default:
            return false
        }
    }

    /// The Mac is going to sleep: phones that show a plugin say so, instead of a lost connection.
    @objc private func willSleep() {
        phones.asleep = true
        publishPhones()
    }

    @objc private func didWake() {
        phones.asleep = false
        publishPhones()
    }

    // MARK: rigShell (the main page)

    /// The user's input on a panel item, from the tab or the card. False: nothing went to the plugin.
    private func input(_ id: String, _ item: String, _ value: Any?) -> Bool {
        guard let r = plugins?.runner(id), r.state == .running, let s = r.session,
              let ev = s.panelInput(item, value, now: now) else {
            bump("inputDropped")
            return false
        }
        bump("input")
        r.userInput() // WINDOW: the user's own act, so the plugin may open its window now
        nowPlaying?.touched(id)
        r.deliver(ev)
        return true
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = body["id"] as? String ?? ""
        switch m {
        case "pluginPanels":
            // a page that (re)loads: the tabs, and the items of each running plugin's panel
            let l = list()
            pushed = l
            var items: [String: Any] = [:]
            for t in l {
                guard let pid = t["id"] as? String, let r = plugins?.runner(pid), r.state == .running,
                      let it = r.session?.panel.items else { continue }
                items[pid] = it
            }
            reply(["panels": l, "items": items], nil)
        case "pluginPanelInput":
            guard let item = body["item"] as? String, input(id, item, body["value"]) else {
                return reply(["ok": false, "error": "refused"], nil)
            }
            cardChanged(id)
            reply(["ok": true], nil)
        case "pluginPanelShown":
            showing(id) { shown[id] = body["shown"] as? Bool == true }
            reply(["ok": true], nil)
        case "pluginPanelStart":
            guard let pl = plugins else { return reply(["ok": false, "error": "no plugins"], nil) }
            // only a plugin that has a tab (enabled, with a panel); the same start as Settings › Plugins' Start
            guard list().contains(where: { $0["id"] as? String == id }) else {
                return reply(["ok": false, "error": "no such panel"], nil)
            }
            let why = pl.start(id, user: true)
            listChanged()
            reply(why == nil ? ["ok": true] : ["ok": false, "error": why!], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}
#endif
