// AUHOST (D90): what a song keeps about an Audio Unit: its id and its settings, as text. Pure, tested on its own
// (tests/audiounits/main.swift).
import Compression
import Foundation

enum RigAudioUnitFormat {
    /// A song's limit for one instrument's settings, in characters (the chart's: a library is meant to stay under 2 M).
    static let stateMaxChars = 65536
    /// The most a song's text may unpack to: a hand-made file must not fill the memory.
    static let stateMaxBytes = 16 << 20

    /// "646c7320-6170706c": sub type and maker, hex of their four characters (which may be spaces or odd signs).
    static func id(sub: UInt32, maker: UInt32) -> String { String(format: "%08x-%08x", sub, maker) }

    static func parse(id: String) -> (sub: UInt32, maker: UInt32)? {
        let p = id.split(separator: "-", omittingEmptySubsequences: false)
        guard p.count == 2, p.allSatisfy({ $0.count == 8 && $0.allSatisfy { $0.isHexDigit && !$0.isUppercase } }),
              let s = UInt32(p[0], radix: 16), let m = UInt32(p[1], radix: 16) else { return nil }
        return (s, m)
    }

    enum Packed {
        case text(String)
        case tooBig(chars: Int)
        case unusable
    }

    /// "z1:" + base64(zlib(binary property list)).
    static func pack(_ state: [String: Any]) -> Packed {
        guard let plist = try? PropertyListSerialization.data(fromPropertyList: state, format: .binary, options: 0),
              plist.count <= stateMaxBytes,
              let z = try? (plist as NSData).compressed(using: .zlib) as Data else { return .unusable }
        let s = "z1:" + z.base64EncodedString()
        return s.utf8.count <= stateMaxChars ? .text(s) : .tooBig(chars: s.utf8.count)
    }

    /// The settings in `text`, if they are this instrument's (its type, sub type and maker are in every state).
    static func unpack(_ text: String, sub: UInt32, maker: UInt32) -> [String: Any]? {
        guard text.hasPrefix("z1:"), text.utf8.count <= stateMaxChars, let z = Data(base64Encoded: String(text.dropFirst(3))),
              let plist = inflate(z),
              let d = (try? PropertyListSerialization.propertyList(from: plist, options: [], format: nil)) as? [String: Any]
        else { return nil }
        func same(_ key: String, _ want: UInt32) -> Bool {
            guard let n = d[key] as? NSNumber else { return true } // an AUv3 may leave them out
            return UInt32(truncatingIfNeeded: n.int64Value) == want
        }
        return same("subtype", sub) && same("manufacturer", maker) ? d : nil
    }

    /// zlib (raw deflate, as NSData's .zlib) in pieces, up to stateMaxBytes.
    private static func inflate(_ z: Data) -> Data? {
        var out = Data()
        var over = false
        do {
            let f = try OutputFilter(.decompress, using: .zlib) { (d: Data?) in
                guard let d, !over else { return }
                if out.count + d.count > stateMaxBytes { over = true } else { out.append(d) }
            }
            var i = z.startIndex
            while i < z.endIndex, !over {
                let j = min(z.endIndex, i + 4096)
                try f.write(z.subdata(in: i..<j))
                i = j
            }
            if over { return nil }
            try f.finalize()
        } catch { return nil }
        return over || out.isEmpty ? nil : out
    }
}
