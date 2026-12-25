precondition(NativeMarkdownRevealPacer.canContinue(from: "正在", to: "正在输入"))
precondition(!NativeMarkdownRevealPacer.canContinue(from: "正在\n", to: "正在输入"))
precondition(!NativeMarkdownRevealPacer.canContinue(from: "é", to: "e\u{301}a"))
precondition(!NativeMarkdownRevealPacer.canContinue(from: "👨", to: "👨‍👩‍👧‍👦"))

let sample = "你👨‍👩‍👧‍👦好e\u{301}🇨🇳"
var pacer = NativeMarkdownRevealPacer()
let first = pacer.advance(in: "你", from: 0, at: 0, finishing: false)
precondition(first.range == NSRange(location: 0, length: 1))
let early = pacer.advance(in: sample as NSString, from: 1, at: 1.0 / 60, finishing: false)
precondition(early.range.length == 0)
let next = pacer.advance(in: sample as NSString, from: 1, at: 0.05, finishing: false)
let last = pacer.advance(in: sample as NSString, from: NSMaxRange(next.range), at: 0.09, finishing: true)
let fades = first.fades + next.fades + last.fades
precondition(fades.map { (sample as NSString).substring(with: $0.range) } == sample.map(String.init))
for (index, fade) in fades.enumerated() {
  precondition(abs(fade.startedAt - Double(index) * 0.02) < 0.0001)
  precondition(fade.opacity(at: fade.startedAt) == 0)
  precondition(fade.opacity(at: fade.startedAt + 0.23) < 1)
  precondition(fade.opacity(at: fade.startedAt + 0.241) == 1)
}
let opacities = fades.map { $0.opacity(at: 0.1) }
precondition(zip(opacities, opacities.dropFirst()).allSatisfy { $0 > $1 })

let burst = String(repeating: "字", count: 120) as NSString
var burstPacer = NativeMarkdownRevealPacer()
var burstFades: [MarkdownFadeSpan] = []
for tick in 0...90 where burstFades.count < burst.length {
  let frame = burstPacer.advance(in: burst, from: burstFades.count, at: Double(tick) / 60, finishing: false)
  precondition(frame.fades.count == frame.range.length)
  burstFades += frame.fades
}
precondition(burstFades.count == 120)
precondition(zip(burstFades, burstFades.dropFirst()).allSatisfy { $0.startedAt < $1.startedAt })

let long = String(repeating: "长", count: 60_000) as NSString
let bulk = pacer.advance(in: long, from: 0, at: 1, finishing: false)
precondition(bulk.fades.count == 1 && bulk.fades[0].range == bulk.range)
precondition(bulk.fades[0].opacity(at: 1) == 0 && bulk.range.length == long.length - 120)
var cursor = NSMaxRange(bulk.range)
for tick in 1...32 where cursor < long.length {
  let frame = pacer.advance(in: long, from: cursor, at: 1 + Double(tick) / 60, finishing: true)
  precondition(frame.range.location == cursor)
  cursor = NSMaxRange(frame.range)
}
precondition(cursor == long.length)

let trace = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
let events = try trace.split(separator: "\n").compactMap { line -> (Double, String)? in
  let record = try JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
  guard let event = record["aiSessionEvent"] as? [String: Any],
        let payload = event["payload"] as? [String: Any],
        let delta = payload["delta"] as? String else { return nil }
  return (record["elapsedMs"] as! Double / 1000, delta)
}
precondition(events.count == 343)
for fps in [30, 60] {
  var received = ""
  var visible = ""
  var index = 0
  var replay = NativeMarkdownRevealPacer()
  for tick in 0...(fps * 7) {
    let now = events[0].0 + Double(tick) / Double(fps)
    while index < events.count, events[index].0 <= now {
      received += events[index].1
      index += 1
    }
    if visible == received { continue }
    let frame = replay.advance(in: received as NSString, from: visible.utf16.count, at: now, finishing: index == events.count)
    precondition(frame.fades.count == (received as NSString).substring(with: frame.range).count)
    visible += (received as NSString).substring(with: frame.range)
    precondition(received.hasPrefix(visible))
  }
  precondition(index == events.count && visible == received)
}
