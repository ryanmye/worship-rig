// RigOutputKeeper (2.10, D101) without a sound card: a pretend Mac whose outputs come and go, and a clock the test
// turns. Before 2.10 the Mac app opened nothing after a failed open: the first two checks are that fault.
import Foundation

private final class PretendMac {
    var device: RigOutputKeeper.Target? // what an open would play on
    var refuses = false
    var open: RigOutputKeeper.Target?
    var opens = 0, tries = 0
    var callbacks: UInt64 = 0
    var said: [String] = []
    var clock = 0.0
    private var timers: [(Double, () -> Void)] = []
    private(set) var keeper: RigOutputKeeper!

    init(_ device: RigOutputKeeper.Target?) {
        self.device = device
        keeper = RigOutputKeeper(RigOutputKeeper.Hooks(
            target: { [unowned self] in self.device },
            open: { [unowned self] in
                self.tries += 1
                if self.refuses { return "it won't open" }
                self.open = self.device
                self.opens += 1
                return nil
            },
            close: { [unowned self] in self.open = nil },
            rendered: { [unowned self] in self.callbacks },
            say: { [unowned self] in self.said.append($0) },
            after: { [unowned self] s, work in self.timers.append((self.clock + s, work)) }))
    }

    func wait(_ seconds: Double) {
        let end = clock + seconds
        while let i = timers.indices.filter({ timers[$0].0 <= end }).min(by: { timers[$0].0 < timers[$1].0 }) {
            let t = timers.remove(at: i)
            clock = t.0
            t.1()
        }
        clock = end
    }
}

func testOutputKeeper() {
    let speaker = RigOutputKeeper.Target(id: 1, channels: 2, rate: 48000)
    let headset = RigOutputKeeper.Target(id: 2, channels: 2, rate: 44100)

    // a Mac without any output, then headphones
    var m = PretendMac(nil)
    m.keeper.start()
    expect(m.said.isEmpty, "output: a moment without a default isn't reported")
    m.wait(60)
    expect(m.said == [RigOutputKeeper.noOutput], "output: said once in a minute, got \(m.said)")
    expect(m.tries == 0, "output: nothing to open, nothing opened")
    m.device = headset
    m.keeper.devicesChanged()
    expect(m.open == headset, "output: opened as soon as a device appears")
    m = PretendMac(nil)
    m.keeper.start()
    m.wait(20)
    m.device = speaker
    m.wait(RigOutputKeeper.slowest)
    expect(m.open == speaker, "output: found by the slow look when no event came")

    // a device that is there and won't open: no busy loop, and events don't make one
    m = PretendMac(speaker)
    m.refuses = true
    m.keeper.start()
    for _ in 0..<100 { m.keeper.devicesChanged() }
    expect(m.tries == 1, "output: 100 events about nothing new are no tries, got \(m.tries)")
    m.wait(60)
    expect(m.tries >= 10 && m.tries <= 20, "output: tries in a minute, got \(m.tries)")
    expect(m.said == ["it won't open"], "output: said once, got \(m.said)")
    m.refuses = false
    m.wait(RigOutputKeeper.slowest)
    expect(m.open == speaker && m.opens == 1, "output: plays when it opens at last")

    // playing: what is none of our business makes no gap; the default moves; the last output goes and comes back
    m = PretendMac(speaker)
    m.keeper.start()
    m.keeper.devicesChanged()
    expect(m.opens == 1, "output: a microphone plugged in reopens nothing")
    m.device = headset
    m.keeper.devicesChanged()
    m.keeper.devicesChanged() // the device list and the default each say so
    expect(m.open == headset && m.opens == 2, "output: moves with the default, once (\(m.opens))")
    m.device = nil
    m.keeper.devicesChanged()
    expect(m.open == nil && m.said.isEmpty, "output: unplugged, closed")
    m.wait(1)
    expect(m.said == [RigOutputKeeper.noOutput], "output: and said")
    m.device = RigOutputKeeper.Target(id: 7, channels: 2, rate: 44100) // the same headset under a new number
    m.keeper.devicesChanged()
    expect(m.open?.id == 7, "output: it comes back")
    m.wait(60)
    expect(m.opens == 3, "output: and then it is left alone (\(m.opens))")
    m.device = nil
    m.keeper.devicesChanged()
    m.wait(1)
    expect(m.said.count == 2, "output: the next loss is said again")

    // unplugged with another one there: the default follows a moment later, nothing is said
    m = PretendMac(headset)
    m.keeper.start()
    m.refuses = true
    m.device = RigOutputKeeper.Target(id: 2, channels: 0, rate: 44100)
    m.keeper.devicesChanged()
    m.refuses = false
    m.device = speaker
    m.keeper.devicesChanged()
    expect(m.open == speaker && m.said.isEmpty, "output: changes hands without a word (\(m.said))")

    // the same interface unplugged and plugged in before anyone looked, or set to another rate
    m = PretendMac(speaker)
    m.keeper.start()
    m.device = RigOutputKeeper.Target(id: 1, channels: 2, rate: 96000)
    m.keeper.devicesChanged()
    expect(m.opens == 2, "output: another rate is opened anew")

    // sleep: a unit that goes on is left alone, one that stands still is opened anew
    m = PretendMac(speaker)
    m.keeper.start()
    m.keeper.woke()
    m.wait(1)
    m.callbacks += 100
    m.wait(1)
    expect(m.opens == 1, "output: awake and playing: nothing to do")
    m.keeper.woke()
    m.wait(2)
    expect(m.opens == 2, "output: awake and silent: opened anew")
    m.keeper.woke()
    m.keeper.stop()
    m.wait(10)
    expect(m.open == nil && m.opens == 2, "output: stopped stays stopped")
    m.keeper.devicesChanged()
    m.keeper.woke()
    m.wait(60)
    expect(m.opens == 2, "output: nothing opens unasked")
}
