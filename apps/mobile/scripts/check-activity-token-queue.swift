import Foundation

@main struct ActivityTokenQueueCheck {
  static func main() {
    var queue = ActivityTokenQueue()
    let start = ContinuousClock.now
    queue.enqueue("active", Data([1]), now: start)
    queue.enqueue(nil, Data([2]), now: start)
    for delay in [1, 2, 4] {
      for generation in ["active", nil] {
        let report = queue.next!
        precondition(report.generation == generation && report.failures < 3)
        queue.complete(report, status: nil, now: report.due)
        if generation == nil { precondition(queue.next!.due == report.due.advanced(by: .seconds(delay))) }
      }
    }
    let connected = start.advanced(by: .seconds(5))
    queue.resume(now: connected)
    for generation in ["active", nil] {
      let report = queue.next!
      precondition(report.generation == generation && report.due == connected && report.failures == 3)
      queue.complete(report, status: 200, now: connected)
    }
    queue.resume()
    precondition(queue.next == nil)

    queue.enqueue("active", Data([3]))
    let obsolete = queue.next!
    queue.enqueue("active", Data([4]))
    queue.complete(obsolete, status: 200)
    precondition(queue.next?.token == Data([4]))
    let rotated = queue.next!
    queue.enqueue("active", nil)
    queue.complete(rotated, status: nil)
    let dismissal = queue.next!
    precondition(dismissal.generation == "active" && dismissal.token == nil && dismissal.failures == 0)
    for status in [408, 429, 503] {
      queue.complete(queue.next!, status: status)
    }
    precondition(queue.next?.failures == 3)
    queue.complete(queue.next!, status: 410)
    precondition(queue.next == nil)
    queue.enqueue("ended", Data([5]))
    let ended = queue.next!
    queue.discard("ended")
    queue.complete(ended, status: nil)
    precondition(queue.next == nil)
  }
}
