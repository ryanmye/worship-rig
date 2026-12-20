// Lane SETFLOWTEST (the D65 gate with a real SetFlow): the set of topics the main page watches for integrations, as
// RigPluginIntegrations keeps it. Pure, so tools/plugins/swift-unit.sh tests it (tests/plugins/state-watch.swift).
//
// Found by the real-app run: an integration enabled before launch starts (RigPlugins.launch) right after loadUI, and
// its rig.subscribe reached the page before main.js had defined __rigShell.pluginState. The page answered nothing,
// but the set was recorded as watched, so every later subscribe matched it and was never sent: the plugin got no
// state.* event for the whole run (SetFlow: "no Rig song" for every song) until it was stopped and started again. A
// page reload (View › Reload Window, the crash page) lost the page's watch the same way.
import Foundation

struct RigPluginStateWatch {
    /// What the page has confirmed it watches (or what is on its way to it).
    private(set) var watched = Set<String>()

    /// The set to send to the page for `want`, or nil when the page already watches exactly that.
    mutating func send(_ want: Set<String>) -> Set<String>? {
        guard want != watched else { return nil }
        watched = want
        return want
    }

    /// The page's answer to sending `sent`. No answer (the page isn't up yet, or is reloading) means it watches
    /// nothing: forget the set, so the next `send` goes out again. A newer send in flight is left alone.
    mutating func answered(_ ok: Bool, for sent: Set<String>) {
        if !ok && watched == sent { watched = [] }
    }

    /// A new document in the main page: its watch is empty.
    mutating func pageReloaded() {
        watched = []
    }
}
