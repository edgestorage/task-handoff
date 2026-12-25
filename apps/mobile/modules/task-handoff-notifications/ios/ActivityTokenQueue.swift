import Foundation

struct ActivityTokenQueue {
  struct Report: Equatable {
    let generation: String?
    let token: Data?
    var due: ContinuousClock.Instant
    var failures = 0
  }

  private var reports: [Report] = []
  var next: Report? { reports.min { $0.due < $1.due } }

  mutating func enqueue(_ generation: String?, _ token: Data?, now: ContinuousClock.Instant = .now) {
    discard(generation)
    reports.append(Report(generation: generation, token: token, due: now))
  }

  mutating func discard(_ generation: String?) {
    reports.removeAll { $0.generation == generation }
  }

  mutating func resume(now: ContinuousClock.Instant = .now) {
    for index in reports.indices where reports[index].due > now { reports[index].due = now }
  }

  mutating func complete(_ report: Report, status: Int?, now: ContinuousClock.Instant = .now) {
    guard let index = reports.firstIndex(of: report) else { return }
    if let status, status < 500 && status != 408 && status != 429 {
      reports.remove(at: index)
      return
    }
    let delay = min(300, 1 << min(report.failures, 9))
    reports[index].due = now.advanced(by: .seconds(delay))
    reports[index].failures += 1
  }
}
