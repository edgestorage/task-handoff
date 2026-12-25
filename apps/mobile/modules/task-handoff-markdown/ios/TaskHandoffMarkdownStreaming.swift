import Foundation

struct MarkdownFadeSpan {
  static let duration: TimeInterval = 0.24
  let range: NSRange
  let startedAt: TimeInterval

  func opacity(at now: TimeInterval) -> CGFloat {
    let progress = max(0, min(1, (now - startedAt) / Self.duration))
    return CGFloat(progress * (1 + progress * (1 - progress)))
  }
}

struct NativeMarkdownRevealPacer {
  static let individualLimit = 240
  private static let normalInterval: TimeInterval = 0.02
  private var lastStart: TimeInterval?
  private var caughtUp = true
  private var finishInterval: TimeInterval?

  static func canContinue(from visible: String, to target: String) -> Bool {
    guard !visible.isEmpty else { return true }
    let text = target as NSString
    let offset = visible.utf16.count
    guard offset <= text.length, target.utf8.starts(with: visible.utf8) else { return false }
    return offset == text.length || text.rangeOfComposedCharacterSequence(at: offset).location == offset
  }

  mutating func advance(
    in text: NSString,
    from offset: Int,
    at now: TimeInterval,
    finishing: Bool
  ) -> (range: NSRange, fades: [MarkdownFadeSpan]) {
    let backlog = text.length - offset
    guard backlog > 0 else { return (NSRange(location: offset, length: 0), []) }
    let rate = 1 / Self.normalInterval + 1.75 * Double(max(0, backlog - 32))
    finishInterval = finishing ? min(finishInterval ?? Self.normalInterval, 0.48 / Double(backlog)) : nil
    let interval = max(1.0 / 240, min(1 / rate, finishInterval ?? Self.normalInterval))
    let earliestStart = caughtUp ? now : now - 0.05
    var start = max(earliestStart, lastStart.map { $0 + interval } ?? now)
    var cursor = offset
    var fades: [MarkdownFadeSpan] = []
    while start <= now, cursor < text.length {
      let range: NSRange
      if text.length - cursor > Self.individualLimit {
        let boundary = text.rangeOfComposedCharacterSequence(at: text.length - Self.individualLimit / 2)
        let end = boundary.location > cursor ? boundary.location : NSMaxRange(boundary)
        range = NSRange(location: cursor, length: end - cursor)
      } else {
        range = text.rangeOfComposedCharacterSequence(at: cursor)
      }
      fades.append(MarkdownFadeSpan(range: range, startedAt: start))
      lastStart = start
      start += interval
      cursor = NSMaxRange(range)
    }
    caughtUp = cursor == text.length
    if caughtUp { finishInterval = nil }
    return (NSRange(location: offset, length: cursor - offset), fades)
  }
}

struct NativeMarkdownStreamBlock: Equatable {
  let id: Int
  let source: String
}

struct NativeMarkdownStreamState: Equatable {
  static let empty = NativeMarkdownStreamState(
    source: "",
    stableBlocks: [],
    tailSource: "",
    nextBlockId: 0
  )

  let source: String
  let stableBlocks: [NativeMarkdownStreamBlock]
  let tailSource: String
  let nextBlockId: Int

  static func advance(
    _ previous: NativeMarkdownStreamState,
    to source: String,
    minimumStableLength: Int = 512
  ) -> NativeMarkdownStreamState {
    guard source != previous.source else { return previous }

    var stableBlocks = source.hasPrefix(previous.source) ? previous.stableBlocks : []
    var tail = source.hasPrefix(previous.source)
      ? previous.tailSource + source.dropFirst(previous.source.count)
      : source
    var nextBlockId = stableBlocks.last.map { $0.id + 1 } ?? 0

    while let cutoff = NativeMarkdownStreamSplitter.stableCutoff(
      in: tail,
      minimumLength: minimumStableLength
    ) {
      guard cutoff > 0, cutoff < tail.utf16.count else { break }
      let cutoffIndex = String.Index(utf16Offset: cutoff, in: tail)
      stableBlocks.append(NativeMarkdownStreamBlock(
        id: nextBlockId,
        source: String(tail[..<cutoffIndex])
      ))
      nextBlockId += 1
      tail = String(tail[cutoffIndex...])
    }

    return NativeMarkdownStreamState(
      source: source,
      stableBlocks: stableBlocks,
      tailSource: tail,
      nextBlockId: nextBlockId
    )
  }
}

enum NativeMarkdownStreamSplitter {
  private static let referenceDefinition = try! NSRegularExpression(
    pattern: "(?m)^[ \\t]{0,3}\\[[^\\]\\n]+\\]:[ \\t]*\\S"
  )

  /// Returns a UTF-16 offset after a completed, conservative top-level block boundary.
  ///
  /// The streaming renderer only freezes content that cannot be reinterpreted by later
  /// input. Incomplete fences, lists, block quotes, tables, indented continuations and
  /// document-scoped reference definitions remain in the mutable tail. The final render
  /// still parses the complete document once, so this splitter is a performance boundary
  /// rather than a second Markdown parser.
  static func stableCutoff(in source: String, minimumLength: Int) -> Int? {
    guard source.utf16.count > minimumLength else { return nil }
    if referenceDefinition.firstMatch(
      in: source,
      range: NSRange(location: 0, length: source.utf16.count)
    ) != nil {
      return nil
    }

    let text = source as NSString
    let lineStarts = lineStartOffsets(in: text)
    guard lineStarts.count > 1 else { return nil }

    var openFence: (character: unichar, length: Int)?
    var lineIndex = 0
    while lineIndex < lineStarts.count {
      let lineRange = range(ofLineAt: lineIndex, lineStarts: lineStarts, text: text)
      let line = text.substring(with: lineRange)

      if let fence = openFence {
        if closesFence(line, fence: fence) {
          openFence = nil
        }
        lineIndex += 1
        continue
      }

      if let fence = opensFence(line) {
        openFence = fence
        lineIndex += 1
        continue
      }

      guard isBlank(line) else {
        lineIndex += 1
        continue
      }

      var nextContentIndex = lineIndex + 1
      while nextContentIndex < lineStarts.count {
        let nextRange = range(ofLineAt: nextContentIndex, lineStarts: lineStarts, text: text)
        if !isBlank(text.substring(with: nextRange)) { break }
        nextContentIndex += 1
      }
      guard nextContentIndex < lineStarts.count else { return nil }

      let cutoff = lineStarts[nextContentIndex]
      guard cutoff >= minimumLength else {
        lineIndex = nextContentIndex
        continue
      }
      let nextRange = range(ofLineAt: nextContentIndex, lineStarts: lineStarts, text: text)
      let nextLine = text.substring(with: nextRange)
      guard isSafeFollowingBlock(nextLine) else {
        lineIndex = nextContentIndex
        continue
      }
      // A reference definition may arrive later in the document. A frozen prefix
      // containing any bracketed link-like syntax can no longer be reinterpreted,
      // so keep that prefix mutable until the document is complete.
      guard !containsReferenceSensitiveSyntax(text, in: NSRange(location: 0, length: cutoff)) else {
        lineIndex = nextContentIndex
        continue
      }
      return cutoff
    }

    return nil
  }

  private static func lineStartOffsets(in text: NSString) -> [Int] {
    var starts = [0]
    var searchLocation = 0
    while searchLocation < text.length {
      let newline = text.range(
        of: "\n",
        options: [],
        range: NSRange(location: searchLocation, length: text.length - searchLocation)
      )
      if newline.location == NSNotFound { break }
      let next = NSMaxRange(newline)
      starts.append(next)
      searchLocation = next
    }
    return starts
  }

  private static func range(ofLineAt index: Int, lineStarts: [Int], text: NSString) -> NSRange {
    let start = lineStarts[index]
    let end = index + 1 < lineStarts.count ? lineStarts[index + 1] - 1 : text.length
    return NSRange(location: start, length: max(0, end - start))
  }

  private static func isBlank(_ line: String) -> Bool {
    line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private static func opensFence(_ line: String) -> (character: unichar, length: Int)? {
    let (indent, content) = splitIndent(line)
    guard indent <= 3, let first = content.utf16.first, first == 0x60 || first == 0x7E else {
      return nil
    }
    var length = 0
    for unit in content.utf16 {
      guard unit == first else { break }
      length += 1
    }
    return length >= 3 ? (first, length) : nil
  }

  private static func closesFence(
    _ line: String,
    fence: (character: unichar, length: Int)
  ) -> Bool {
    let (indent, content) = splitIndent(line)
    guard indent <= 3, let first = content.utf16.first, first == fence.character else {
      return false
    }
    var length = 0
    for unit in content.utf16 {
      guard unit == first else { break }
      length += 1
    }
    guard length >= fence.length else { return false }
    return content.dropFirst(length).trimmingCharacters(in: .whitespaces).isEmpty
  }

  private static func splitIndent(_ line: String) -> (Int, Substring) {
    var indent = 0
    var index = line.startIndex
    while index < line.endIndex {
      if line[index] == " " {
        indent += 1
      } else if line[index] == "\t" {
        indent += 4 - (indent % 4)
      } else {
        break
      }
      index = line.index(after: index)
    }
    return (indent, line[index...])
  }

  private static func isSafeFollowingBlock(_ line: String) -> Bool {
    let (indent, content) = splitIndent(line)
    guard indent < 4, let first = content.first else { return false }

    if first == ">" || first == "|" || first == "<" { return false }
    if isListMarker(content) { return false }
    if first == "[" { return false }
    return true
  }

  private static func containsReferenceSensitiveSyntax(_ text: NSString, in range: NSRange) -> Bool {
    text.range(of: "[", options: [], range: range).location != NSNotFound
  }

  private static func isListMarker(_ line: Substring) -> Bool {
    guard let first = line.first else { return false }
    if first == "-" || first == "*" || first == "+" {
      let rest = line.dropFirst()
      return rest.first?.isWhitespace ?? true
    }

    var index = line.startIndex
    var digits = 0
    while index < line.endIndex, line[index].isNumber, digits < 9 {
      digits += 1
      index = line.index(after: index)
    }
    guard digits > 0, index < line.endIndex, line[index] == "." || line[index] == ")" else {
      return false
    }
    index = line.index(after: index)
    return index == line.endIndex || line[index].isWhitespace
  }
}
