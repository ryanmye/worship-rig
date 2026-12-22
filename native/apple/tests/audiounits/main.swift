// AUHOST (D90): RigAudioUnitFormat on its own: ids, settings there and back, and what must be refused.
//   swiftc Sources/Shared/RigAudioUnitFormat.swift tests/audiounits/main.swift -o <tmp> && <tmp>
import Foundation

var failed = 0
func check(_ ok: Bool, _ what: String) {
    if !ok { failed += 1; print("FAIL \(what)") }
}
typealias F = RigAudioUnitFormat
let sub: UInt32 = 0x646c7320, maker: UInt32 = 0x6170706c

check(F.id(sub: sub, maker: maker) == "646c7320-6170706c", "id")
check(F.parse(id: "646c7320-6170706c").map { $0.sub == sub && $0.maker == maker } == true, "parse")
for bad in ["", "dls -appl", "646C7320-6170706c", "646c7320", "646c7320-6170706c-1", "+46c7320-6170706c"] {
    check(F.parse(id: bad) == nil, "parse refuses \(bad)")
}

let state: [String: Any] = ["type": Int(0x61756d75), "subtype": Int(sub), "manufacturer": Int(maker), "name": "x",
                            "data": Data((0..<5000).map { UInt8($0 % 7) })]
guard case .text(let text) = F.pack(state) else { fatalError("pack") }
check(text.hasPrefix("z1:") && text.count < 1000, "packed small: \(text.count)")
let back = F.unpack(text, sub: sub, maker: maker)
check(back.map { NSDictionary(dictionary: $0).isEqual(to: state) } == true, "there and back")
check(F.unpack(text, sub: sub + 1, maker: maker) == nil, "another plugin's settings are refused")
check(F.unpack(String(text.dropFirst(3)), sub: sub, maker: maker) == nil, "no z1:")
check(F.unpack("z1:AAAA", sub: sub, maker: maker) == nil, "not zlib")
check(F.unpack(String(text.dropLast(40)) + "====", sub: sub, maker: maker) == nil, "cut short")

// noise doesn't shrink: over the song's limit
var g = SystemRandomNumberGenerator()
let noise = Data((0..<60000).map { _ in UInt8.random(in: 0...255, using: &g) })
if case .tooBig(let n) = F.pack(["data": noise]) { check(n > F.stateMaxChars, "size") } else { check(false, "too big") }

// a bomb: 40 MB of zeros in a few KB of text
let zeros = try! PropertyListSerialization.data(fromPropertyList: ["data": Data(count: 40 << 20)], format: .binary, options: 0)
let bomb = "z1:" + ((try! (zeros as NSData).compressed(using: .zlib)) as Data).base64EncodedString()
check(bomb.count < F.stateMaxChars, "the bomb is small: \(bomb.count)")
check(F.unpack(bomb, sub: sub, maker: maker) == nil, "a bomb is refused")

print(failed == 0 ? "audiounits: ok" : "audiounits: \(failed) failed")
exit(failed == 0 ? 0 : 1)
