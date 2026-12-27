// One file on a server, fetched in parts (Rig 2.14.2, lane DELTA; from RigPluginDelta.swift, 2.14.1). Foundation only. A
// plugin's update (RigDeltaFetch) and Rig's own (RigAppDelta) stand on it: what is asked for and what becomes of the bytes is
// theirs; here is everything about the line:
//   one request after the other, each for one part (Range); an answer is only taken if it is that part of a file of that size with
//   the ETag of the answers before; a line that drops goes on where it was, `retries` times in all; after the first redirect
//   the next requests go straight there; only to hosts that `allowed` takes; `cancel`
#if os(macOS)
import Foundation

enum RigRanges {
    /// Two parts with less than this between them are one request.
    static let joinGap: Int64 = 16 << 10
    static let requestsMax = 32

    /// Is it worth it: at least a tenth, and 1 MB, less than the whole.
    static func worth(_ need: Int64, of size: Int64) -> Bool { size - need >= max(size / 10, 1 << 20) }

    /// The requests for `need` (in order, none over another): small gaps are fetched too, and of the rest the widest stay.
    static func join(_ need: [Range<Int64>]) -> [Range<Int64>] {
        let gaps = need.indices.dropFirst().map { (at: $0, wide: need[$0].lowerBound - need[$0 - 1].upperBound) }
        let split = Set(gaps.filter { $0.wide >= joinGap }.sorted { $0.wide > $1.wide }.prefix(requestsMax - 1).map(\.at))
        var asks: [Range<Int64>] = []
        for (i, r) in need.enumerated() {
            if i > 0, !split.contains(i) { asks[asks.count - 1] = asks[asks.count - 1].lowerBound..<r.upperBound } else { asks.append(r) }
        }
        return asks
    }
}

/// `start` once; `done` once, on the main thread. Everything else happens on `queue`, one thing after the other.
class RigRangeFetch: NSObject, URLSessionDataDelegate {
    enum End: Equatable {
        case made
        case cancelled
        /// It has to be fetched whole, and why.
        case whole(String)
    }

    let url: URL
    /// The whole file's.
    let size: Int64
    private let userAgent: String
    private let allowed: (URL?) -> Bool
    private let retries: Int
    private let resource: TimeInterval
    let queue = DispatchQueue(label: "rig.delta", qos: .utility)
    private var session: URLSession!
    private var progress: ((Int64, Int64) -> Void)?
    private var done: ((End) -> Void)?

    private let lock = NSLock()
    private var isStopped = false
    var stopped: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isStopped
    }

    // the request that runs
    private var task: URLSessionDataTask?
    private var at: Int64 = 0
    private var until: Int64 = 0
    private var sink: ((Data) -> Bool)?
    private var then: (() -> Void)?
    private var refused: (why: String, again: Bool)?
    private var tried = 0
    private var etag: String?
    /// Where the first answer came from after its redirect: the next ones ask there.
    private var direct: URL?

    /// Bytes that came, and all that have to come (0: not known yet).
    var got: Int64 = 0
    var total: Int64 = 0
    private var told = Date.distantPast
    /// Why the bytes that came couldn't be taken, if there is more to say.
    var fault: String?

    init(url: URL, size: Int64, userAgent: String, resource: TimeInterval, retries: Int, allowed: @escaping (URL?) -> Bool) {
        self.url = url
        self.size = size
        self.userAgent = userAgent
        self.resource = resource
        self.retries = retries
        self.allowed = allowed
        super.init()
    }

    /// The work, on `queue`: it ends with `finish`.
    func begin() { finish(.whole("nothing to do")) }
    /// On `queue`, before `done` hears of it.
    func ending(_ e: End) {}

    /// `progress`: (bytes that came, all that have to come), from when that is known.
    func start(progress: ((Int64, Int64) -> Void)?, done: @escaping (End) -> Void) {
        self.progress = progress
        self.done = done
        let conf = URLSessionConfiguration.ephemeral
        conf.timeoutIntervalForRequest = 60
        conf.timeoutIntervalForResource = resource
        conf.requestCachePolicy = .reloadIgnoringLocalCacheData
        conf.urlCache = nil
        conf.httpCookieStorage = nil
        conf.httpShouldSetCookies = false
        let q = OperationQueue()
        q.underlyingQueue = queue
        q.maxConcurrentOperationCount = 1
        session = URLSession(configuration: conf, delegate: self, delegateQueue: q) // it keeps this until `finish`
        queue.async { [self] in
            guard allowed(url) else { return finish(.whole("refused \(url.host ?? "?")")) }
            begin()
        }
    }

    func cancel() {
        lock.lock()
        isStopped = true
        lock.unlock()
        queue.async { [self] in // a file that is being read ends by itself
            if let t = task { t.cancel() } else { finish(.cancelled) }
        }
    }

    func finish(_ e: End) {
        guard let d = done else { return }
        done = nil
        progress = nil
        sink = nil
        then = nil
        ending(e)
        session.invalidateAndCancel()
        DispatchQueue.main.async { d(e) }
    }

    func tell(_ now: Bool = false) {
        guard total > 0, now || Date().timeIntervalSince(told) >= 0.1 else { return }
        told = Date()
        let p = progress, g = got, t = total
        DispatchQueue.main.async { p?(g, t) }
    }

    // MARK: one part from the server

    /// The bytes of `r` go into `into` as they come (false: it can't take them); `then` once all are there.
    func ask(_ r: Range<Int64>, into: @escaping (Data) -> Bool, _ then: @escaping () -> Void) {
        at = r.lowerBound
        until = r.upperBound
        sink = into
        self.then = then
        request()
    }

    /// From where the last answer broke off.
    private func request() {
        if stopped { return finish(.cancelled) }
        var q = URLRequest(url: direct ?? url)
        q.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        q.setValue("bytes=\(at)-\(until - 1)", forHTTPHeaderField: "Range")
        q.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if let etag, !etag.hasPrefix("W/") { q.setValue(etag, forHTTPHeaderField: "If-Range") }
        refused = nil
        let t = session.dataTask(with: q)
        task = t
        t.resume()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(allowed(request.url) ? request : nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        refused = refusal(response as? HTTPURLResponse)
        if refused == nil { direct = response.url }
        completionHandler(refused == nil ? .allow : .cancel)
    }

    /// nil: it is the part that was asked for, of the file the other parts came from.
    private func refusal(_ r: HTTPURLResponse?) -> (why: String, again: Bool)? {
        guard let r else { return ("no answer", false) }
        guard r.statusCode == 206 else {
            // the address after the redirect is only good for a while; a busy server may answer later
            let old = direct != nil && (400..<500).contains(r.statusCode)
            if old { direct = nil }
            return (r.statusCode == 200 ? "the server sends the whole file" : "HTTP \(r.statusCode)",
                    old || r.statusCode == 429 || r.statusCode >= 500)
        }
        guard r.value(forHTTPHeaderField: "Content-Range")?.lowercased() == "bytes \(at)-\(until - 1)/\(size)" else {
            return ("another part than asked for", false)
        }
        let tag = r.value(forHTTPHeaderField: "ETag")
        if let etag, etag != tag { return ("the file on the server changed", false) }
        etag = tag
        return nil
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard refused == nil, !stopped, let sink else { return }
        if Int64(data.count) > until - at {
            refused = ("more than asked for", false)
        } else if !sink(data) {
            refused = (fault ?? "the file can’t be written", false)
        }
        guard refused == nil else { return dataTask.cancel() }
        at += Int64(data.count)
        got += Int64(data.count)
        tell()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        self.task = nil
        if stopped { return finish(.cancelled) }
        if let refused, !refused.again { return finish(.whole(refused.why)) }
        if refused == nil, error == nil, at == until {
            let t = then
            then = nil
            t?()
            return
        }
        guard tried < retries else {
            return finish(.whole(refused?.why ?? error?.localizedDescription ?? "the line dropped"))
        }
        tried += 1
        queue.asyncAfter(deadline: .now() + RigUpdateDownloader.retryDelay * Double(tried)) { [self] in
            if done != nil { request() }
        }
    }
}
#endif
