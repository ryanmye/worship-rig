// Lane SETFLOWTEST: RigPluginStateWatch, the main page's watch set for integrations (RigPluginIntegrations), compiled
// with the plugin unit tests by tools/plugins/swift-unit.sh.
import Foundation

func testPluginStateWatch() {
    let topics: Set<String> = ["song", "snapshot", "library.index"]
    var w = RigPluginStateWatch()
    expect(w.send(topics) == topics, "state-watch: the first subscribe is sent")
    expect(w.send(topics) == nil, "state-watch: the same set is not sent twice")
    // the launch race: the page didn't answer (main.js not run yet), so the next try must go out again
    w.answered(false, for: topics)
    expect(w.send(topics) == topics, "state-watch: after no answer the set is sent again")
    w.answered(true, for: topics)
    expect(w.send(topics) == nil, "state-watch: once answered it is not sent again")
    // a reload empties the page's watch
    w.pageReloaded()
    expect(w.send(topics) == topics, "state-watch: after a reload the set is sent again")
    // an old send's failure doesn't undo a newer send in flight
    let more = topics.union(["setlist"])
    expect(w.send(more) == more, "state-watch: a bigger set is sent")
    w.answered(false, for: topics)
    expect(w.send(more) == nil, "state-watch: a stale failure leaves the newer set")
    expect(w.send([]) == [], "state-watch: the last run going sends the empty set")
}
