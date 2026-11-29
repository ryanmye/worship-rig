// My Pads: the pad folder of the drone's "My Pads" sound (lane N4, NATIVE-GAPS row 1a pads). UNBUILT on Linux
// (compiled only by CI mac-check). The JS is app/js/native-shell/55-pads.js (test/unit/native-shell/pads.test.mjs);
// the listing is rig_hostkit's port of server.js walkPads (ctest hostkit-pads, test/unit/hostkit/pads-parity.test.mjs);
// Chrome + rig-devhost --pads runs the same listing and core on Linux (test/unit/hostkit/pads-devhost.test.mjs).
//
//   choosePadFolder  Mac: NSOpenPanel for one folder (a sheet on the window), the path kept in UserDefaults
//                    (`RigPadsRoot`, as 1.x kept `padsRoot` in rig-shell.json). iPad: UIDocumentPicker for a folder,
//                    kept as a bookmark (`RigPadsBookmark`) whose security scope stays open for the app's life (the
//                    core decodes pads on its worker threads, any time a key changes). Then rig_set_paths(e, NULL,
//                    dir), and the answer {path, name}; {canceled:true} on cancel.
//   listPads         rig_hostkit_list_pads(dir) on `queue`, answered as {json: "<text>"} ([{name, path}],
//                    {"error":"missing"}, or [] with no folder). The iPad first re-resolves its bookmark when the
//                    folder is not there (a drive plugged back in, a moved folder).
//   usePadFolder     (Mac) D11 / DECISIONS D54: a 1.1.1 device block's folder, adopted only when it is a folder here.
//   restore()        at launch, after the engine exists: RIG_PADS_DIR (tests, the self-test; never saved), else the
//                    saved folder. A saved folder that is gone is kept (1.x did too): listPads then answers
//                    `missing` and the page says "Pad folder not found — is the drive plugged in?".
// Everything runs on the main thread except the listing itself. getInfo().padsRoot is `root` (RigInfo.padsRoot).
import Foundation
#if os(macOS)
import AppKit
#else
import UIKit
import UniformTypeIdentifiers
#endif

final class RigPads: NSObject, RigShellFeature {
    /// One list for both platforms (test/unit/native-shell checks each method has one owner); the iPad answers
    /// usePadFolder `not available`, and 55-pads.js defines it on the Mac only.
    let methods: [String] = ["choosePadFolder", "listPads", "usePadFolder"]
    weak var host: RigHost?
    /// False in the self-test: nothing is read from or written to UserDefaults.
    var persist = true
    /// macOS: the folder's path (1.x rig-shell.json `padsRoot`).
    static let pathKey = "RigPadsRoot"
    /// iPadOS: the folder's bookmark data, plus its last path (so a folder that no longer resolves still answers
    /// `missing` instead of looking unchosen).
    static let bookmarkKey = "RigPadsBookmark"
    static let lastPathKey = "RigPadsLastPath"
    /// The folder the core reads pads from, or nil before one is chosen. Main thread.
    private(set) var root: URL?
    private let queue = DispatchQueue(label: "rig.pads", qos: .userInitiated) // serial: one listing at a time
    private var busy = false
    #if os(iOS)
    /// The URL whose security scope is open (started once, stopped only when another folder replaces it).
    private var scoped: URL?
    private var picker: PickDelegate? // the picker's delegate is weak: keep it until it answers
    #endif

    // MARK: launch

    /// RIG_PADS_DIR first (1.x main.js: `process.env.RIG_PADS_DIR || cfg.padsRoot`), else the saved folder.
    /// getenv, not ProcessInfo.environment: the self-test sets RIG_PADS_DIR with setenv just before the host exists,
    /// and getenv reads the live environment.
    func restore() {
        let env = getenv("RIG_PADS_DIR").map { String(cString: $0) } ?? ""
        if !env.isEmpty {
            return apply(URL(fileURLWithPath: env, isDirectory: true).standardizedFileURL)
        }
        guard persist else { return }
        #if os(macOS)
        if let p = UserDefaults.standard.string(forKey: Self.pathKey), !p.isEmpty {
            apply(URL(fileURLWithPath: p, isDirectory: true))
        }
        #else
        _ = resolveBookmark()
        #endif
    }

    /// The core reads `url` from now on; `root` follows. Main thread.
    private func apply(_ url: URL) {
        root = url
        guard let e = host?.engine else { return }
        let s = rig_set_paths(e, nil, url.path)
        if s != RIG_OK { NSLog("rig pads: rig_set_paths: %@", String(cString: rig_status_string(s))) }
    }

    // MARK: JS -> Swift

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "choosePadFolder":
            choose(reply)
        case "listPads":
            #if os(iOS)
            refreshIfGone()
            #endif
            let dir = root?.path ?? ""
            queue.async {
                let json = Self.list(dir)
                DispatchQueue.main.async { reply(["json": json], nil) }
            }
        case "usePadFolder":
            #if os(macOS)
            reply(use(body["path"] as? String ?? ""), nil)
            #else
            reply(["error": "not available"], nil) // 55-pads.js defines usePadFolder on the Mac only
            #endif
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    /// rig_hostkit_list_pads on the current thread (`queue`). "" = no folder ("[]").
    static func list(_ dir: String) -> String {
        guard let raw = rig_hostkit_list_pads(dir) else { return #"{"error":"out of memory"}"# }
        defer { rig_hostkit_free(raw) }
        return String(cString: raw)
    }

    /// The answer for a folder now in use.
    private static func answer(_ url: URL) -> [String: Any] {
        ["path": url.path, "name": url.lastPathComponent]
    }

    #if os(macOS)
    /// D11 (D54): adopt `path` when it is a folder on this Mac (absolute paths only); saved like a chosen one.
    private func use(_ path: String) -> [String: Any] {
        // n4-skeptic: the block's path is only checked as a non-empty string (store.js validDeviceSetting); no NUL
        // (the C strings below would cut it, and Foundation may refuse it) and no longer than macOS's PATH_MAX
        guard path.hasPrefix("/"), !path.contains("\0"), path.utf8.count < 1024 else { return ["error": "not allowed"] }
        let url = URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue else {
            return ["error": "missing"]
        }
        set(url)
        return Self.answer(url)
    }

    private func set(_ url: URL) {
        apply(url)
        if persist { UserDefaults.standard.set(url.path, forKey: Self.pathKey) }
    }

    /// 1.x choosePadFolder: one folder, starting at the current one or ~/Music.
    private func choose(_ reply: @escaping (Any?, String?) -> Void) {
        guard !busy else { return reply(["error": "busy"], nil) }
        busy = true
        let p = NSOpenPanel()
        p.title = "Choose your pad folder"
        p.message = "Pick the folder that holds your pad audio files (one file per key)."
        p.prompt = "Choose"
        p.canChooseFiles = false
        p.canChooseDirectories = true
        p.allowsMultipleSelection = false
        p.canCreateDirectories = false
        p.directoryURL = root ?? FileManager.default.urls(for: .musicDirectory, in: .userDomainMask).first
        let finish: (NSApplication.ModalResponse) -> Void = { [weak self] r in
            guard let self else { return reply(["error": "shell gone"], nil) }
            self.busy = false
            guard r == .OK, let url = p.url else { return reply(["canceled": true], nil) }
            let dir = url.standardizedFileURL
            self.set(dir)
            reply(Self.answer(dir), nil)
        }
        if let w = host?.webView.window {
            p.beginSheetModal(for: w, completionHandler: finish)
        } else {
            p.begin(completionHandler: finish)
        }
    }
    #else
    /// The Files folder picker. The picked URL's scope is opened and kept; the bookmark is saved for the next launch.
    private func choose(_ reply: @escaping (Any?, String?) -> Void) {
        guard !busy else { return reply(["error": "busy"], nil) }
        guard let top = RigLibrary.topViewController() else { return reply(["error": "no window"], nil) }
        busy = true
        let d = PickDelegate { [weak self] url in
            guard let self else { return reply(["error": "shell gone"], nil) }
            self.picker = nil
            self.busy = false
            guard let url else { return reply(["canceled": true], nil) }
            if let why = self.adopt(url) { return reply(["error": why], nil) }
            reply(Self.answer(url), nil)
        }
        picker = d
        let pc = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.folder], asCopy: false)
        pc.allowsMultipleSelection = false
        if let r = root { pc.directoryURL = r }
        pc.delegate = d
        pc.presentationController?.delegate = d // a swipe-away answers as a cancel (n3-skeptic F3's pattern)
        top.present(pc, animated: true)
    }

    /// Open `url`'s scope (kept for the app's life), save its bookmark, use it. nil, or why not.
    private func adopt(_ url: URL) -> String? {
        let opened = url.startAccessingSecurityScopedResource()
        if !opened { NSLog("rig pads: no security scope for %@ (an in-container folder needs none)", url.path) }
        let data: Data
        do {
            // iOS: plain options; the bookmark of a picked URL carries its scope implicitly [U]
            data = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        } catch {
            if opened { url.stopAccessingSecurityScopedResource() }
            return "could not remember that folder (\(error.localizedDescription))"
        }
        hold(url, opened: opened)
        if persist {
            UserDefaults.standard.set(data, forKey: Self.bookmarkKey)
            UserDefaults.standard.set(url.path, forKey: Self.lastPathKey)
        }
        apply(url)
        return nil
    }

    /// Keep `url`'s scope open (if it opened) and close the previous one, also when it is the same folder: a second
    /// pick or a re-resolve (Rescan while the folder is gone) is a new URL whose start was counted, so the old start
    /// must be balanced (n4-skeptic: with `old != url` the same folder picked again leaked one start each time).
    /// Callers have started `url` already, so the folder's access never drops to zero in between.
    private func hold(_ url: URL, opened: Bool) {
        if let old = scoped { old.stopAccessingSecurityScopedResource() }
        scoped = opened ? url : nil
    }

    /// The saved bookmark → `root` with its scope open. A stale bookmark is written again while the scope is open
    /// (Apple's advice for bookmarkDataIsStale). A bookmark that no longer resolves leaves `root` at the last path,
    /// so listPads answers `missing`. Returns whether it resolved.
    @discardableResult
    private func resolveBookmark() -> Bool {
        guard persist, let data = UserDefaults.standard.data(forKey: Self.bookmarkKey) else { return false }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [], relativeTo: nil,
                                 bookmarkDataIsStale: &stale) else {
            NSLog("rig pads: the saved pad folder no longer resolves")
            if root == nil, let p = UserDefaults.standard.string(forKey: Self.lastPathKey), !p.isEmpty {
                apply(URL(fileURLWithPath: p, isDirectory: true))
            }
            return false
        }
        let opened = url.startAccessingSecurityScopedResource()
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(fresh, forKey: Self.bookmarkKey)
        }
        UserDefaults.standard.set(url.path, forKey: Self.lastPathKey)
        hold(url, opened: opened)
        apply(url)
        return true
    }

    /// Rescan on the iPad: a folder that is not there now may resolve again (a drive plugged back in).
    private func refreshIfGone() {
        guard let r = root else { return }
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: r.path, isDirectory: &isDir), isDir.boolValue { return }
        resolveBookmark()
    }

    private final class PickDelegate: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
        private var done: ((URL?) -> Void)?
        init(_ done: @escaping (URL?) -> Void) { self.done = done }
        private func answer(_ url: URL?) {
            let d = done
            done = nil // once: a picker may report both
            d?(url)
        }
        func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { answer(urls.first) }
        func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { answer(nil) }
        func presentationControllerDidDismiss(_ p: UIPresentationController) { answer(nil) }
    }
    #endif
}
