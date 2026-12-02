import UIKit

struct ComposerReference: Codable, Equatable {
  let kind: String
  let name: String
  let path: String

  var payload: [String: String] { ["kind": kind, "name": name, "path": path] }
}

struct ComposerMention: Codable, Equatable {
  let start: Int
  let end: Int
  let reference: ComposerReference

  var payload: [String: Any] { ["start": start, "end": end, "reference": reference.payload] }
}

struct ComposerDocument: Codable, Equatable {
  let text: String
  let mentions: [ComposerMention]?
  let generation: Int?

  init(text: String, mentions: [ComposerMention]? = nil) {
    self.text = text
    self.mentions = mentions
    self.generation = nil
  }

  func attributed(palette: ComposerPalette) -> NSAttributedString {
    let source = text as NSString
    let result = NSMutableAttributedString(string: "")
    var offset = 0
    for mention in mentions ?? [] {
      guard mention.start >= offset, mention.end > mention.start, mention.end <= source.length else { continue }
      let range = NSRange(location: mention.start, length: mention.end - mention.start)
      result.append(NSAttributedString(string: source.substring(with: NSRange(location: offset, length: mention.start - offset)), attributes: palette.attributes))
      result.append(NSAttributedString(attachment: ComposerAttachment(label: source.substring(with: range), reference: mention.reference, palette: palette)))
      offset = mention.end
    }
    result.append(NSAttributedString(string: source.substring(from: offset), attributes: palette.attributes))
    return result
  }
}

struct ComposerProjection {
  let document: ComposerDocument
  let offsets: [Int]

  init(_ storage: NSAttributedString) {
    let source = storage.string as NSString
    var text = ""
    var mentions: [ComposerMention] = []
    var offsets = [0]
    storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { attribute, range, _ in
      if let attachment = attribute as? ComposerAttachment, range.length == 1 {
        let start = offsets.last ?? 0
        let end = start + attachment.label.utf16.count
        text.append(attachment.label)
        mentions.append(ComposerMention(start: start, end: end, reference: attachment.reference))
        offsets.append(end)
      } else {
        let start = offsets.last ?? 0
        text.append(source.substring(with: range))
        for delta in 0..<range.length { offsets.append(start + delta + 1) }
      }
    }
    self.document = ComposerDocument(text: text, mentions: mentions)
    self.offsets = offsets
  }

  func nativeRange(start: Int, end: Int) -> NSRange? {
    guard end >= start, let lower = offsets.firstIndex(of: start), let upper = offsets.firstIndex(of: end) else { return nil }
    return NSRange(location: lower, length: upper - lower)
  }
}

struct ComposerPalette {
  let font: UIFont
  let text: UIColor
  let chipText: UIColor
  let chipBackground: UIColor

  var attributes: [NSAttributedString.Key: Any] { [.font: font, .foregroundColor: text] }
}

final class ComposerAttachment: NSTextAttachment {
  let label: String
  let reference: ComposerReference
  private var palette: ComposerPalette

  init(label: String, reference: ComposerReference, palette: ComposerPalette) {
    self.label = label
    self.reference = reference
    self.palette = palette
    super.init(data: nil, ofType: nil)
    accessibilityLabel = "\(reference.name), \(reference.path)"
  }

  required init?(coder: NSCoder) { nil }

  override func attachmentBounds(for textContainer: NSTextContainer?, proposedLineFragment lineFrag: CGRect, glyphPosition position: CGPoint, characterIndex: Int) -> CGRect {
    let width = (reference.name as NSString).size(withAttributes: [.font: palette.font]).width + 32
    return CGRect(x: 0, y: palette.font.descender, width: max(1, min(width, lineFrag.width)), height: ceil(palette.font.lineHeight))
  }

  override func image(forBounds imageBounds: CGRect, textContainer: NSTextContainer?, characterIndex: Int) -> UIImage? {
    guard imageBounds.width > 0, imageBounds.height > 0 else { return nil }
    let frame = CGRect(origin: .zero, size: imageBounds.size)
    return UIGraphicsImageRenderer(size: frame.size).image { _ in
      palette.chipBackground.setFill()
      UIBezierPath(roundedRect: frame, cornerRadius: 4).fill()
      let symbol = ["file": "doc", "directory": "folder", "skill": "bolt", "app": "square.grid.2x2", "plugin": "puzzlepiece.extension"][reference.kind] ?? "link"
      let icon = UIImage(systemName: symbol)?.withTintColor(palette.chipText, renderingMode: .alwaysOriginal)
      let iconSize = min(14, frame.height)
      icon?.draw(in: CGRect(x: 5, y: (frame.height - iconSize) / 2, width: iconSize, height: iconSize))
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineBreakMode = .byTruncatingTail
      (reference.name as NSString).draw(in: CGRect(x: 23, y: 0, width: max(0, frame.width - 28), height: frame.height), withAttributes: [
        .font: palette.font, .foregroundColor: palette.chipText, .paragraphStyle: paragraph
      ])
    }
  }
}
