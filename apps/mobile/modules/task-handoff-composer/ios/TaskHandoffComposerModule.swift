import ExpoModulesCore
import UIKit

public final class TaskHandoffComposerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskHandoffComposer")

    View(TaskHandoffComposerView.self) {
      Events("onSnapshot", "onFocusChange", "onContentHeight", "onMentionPress", "onMenuKey")
      Prop("document") { (view: TaskHandoffComposerView, document: String) in view.setDocument(document) }
      Prop("editable") { (view: TaskHandoffComposerView, editable: Bool) in view.editor.isEditable = editable }
      Prop("placeholder") { (view: TaskHandoffComposerView, placeholder: String) in view.placeholder.text = placeholder }
      Prop("inputLabel") { (view: TaskHandoffComposerView, label: String) in view.editor.accessibilityLabel = label }
      Prop("verticalAlignment") { (view: TaskHandoffComposerView, alignment: String) in view.verticalAlignment = alignment }
      Prop("textColor") { (view: TaskHandoffComposerView, color: UIColor) in view.textColor = color }
      Prop("chipTextColor") { (view: TaskHandoffComposerView, color: UIColor) in view.chipTextColor = color }
      Prop("chipBackgroundColor") { (view: TaskHandoffComposerView, color: UIColor) in view.chipBackgroundColor = color }
      Prop("placeholderColor") { (view: TaskHandoffComposerView, color: UIColor) in view.placeholder.textColor = color }
      Prop("menuOpen") { (view: TaskHandoffComposerView, open: Bool) in view.editor.menuOpen = open }

      AsyncFunction("blurInput") { (view: TaskHandoffComposerView) in view.blur() }.runOnQueue(.main)
      AsyncFunction("focusInput") { (view: TaskHandoffComposerView, cursor: Int?) in view.focus(cursor: cursor) }.runOnQueue(.main)
      AsyncFunction("isCurrent") { (view: TaskHandoffComposerView, revision: Int) in view.isCurrent(revision) }.runOnQueue(.main)
      AsyncFunction("replaceRange") { (view: TaskHandoffComposerView, revision: Int, start: Int, end: Int, replacement: String) in
        view.replace(revision: revision, start: start, end: end, json: replacement)
      }.runOnQueue(.main)
    }
  }
}

final class ComposerTextView: UITextView {
  var onUnmark: (() -> Void)?
  var onMenuAction: ((String) -> Void)?
  var menuOpen = false

  private let menuKeys = [UIKeyCommand.inputUpArrow: "previous", UIKeyCommand.inputDownArrow: "next", "\r": "select", "\t": "select", UIKeyCommand.inputEscape: "close"]

  override var keyCommands: [UIKeyCommand]? {
    let system = super.keyCommands ?? []
    guard menuOpen, markedTextRange == nil else { return system }
    return menuKeys.keys.map { input in
      let command = UIKeyCommand(input: input, modifierFlags: [], action: #selector(handleMenuKey(_:)))
      command.wantsPriorityOverSystemBehavior = true
      return command
    } + system
  }

  @objc private func handleMenuKey(_ command: UIKeyCommand) {
    guard menuOpen, markedTextRange == nil, let input = command.input, let key = menuKeys[input] else { return }
    onMenuAction?(key)
  }

  override func unmarkText() {
    super.unmarkText()
    onUnmark?()
  }

  override func copy(_ sender: Any?) {
    let range = selectedRange
    guard range.length > 0 else { return }
    UIPasteboard.general.string = ComposerProjection(textStorage.attributedSubstring(from: range)).document.text
  }

  override func cut(_ sender: Any?) {
    guard isEditable, selectedRange.length > 0 else { return }
    copy(sender)
    deleteBackward()
  }
}

final class TaskHandoffComposerView: ExpoView, UITextViewDelegate, UIGestureRecognizerDelegate {
  let editor = ComposerTextView(frame: .zero, textContainer: nil)
  let placeholder = UILabel()
  let onSnapshot = EventDispatcher()
  let onFocusChange = EventDispatcher()
  let onContentHeight = EventDispatcher()
  let onMentionPress = EventDispatcher()
  let onMenuKey = EventDispatcher()
  var textColor: UIColor = .label { didSet { applyTextStyle() } }
  var chipTextColor: UIColor = .link
  var chipBackgroundColor: UIColor = .secondarySystemFill
  var verticalAlignment = "top" { didSet { setNeedsLayout() } }
  private var revision = 0
  private var generation = -1
  private var lastHeight: CGFloat = 0
  private var pendingSnapshot = false
  private var applying = false

  private var palette: ComposerPalette {
    ComposerPalette(font: .preferredFont(forTextStyle: .body), text: textColor, chipText: chipTextColor, chipBackground: chipBackgroundColor)
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    editor.delegate = self
    editor.onUnmark = { [weak self] in self?.scheduleSnapshot() }
    editor.onMenuAction = { [weak self] key in self?.onMenuKey(["key": key]) }
    editor.backgroundColor = .clear
    editor.textContainerInset = .zero
    editor.textContainer.lineFragmentPadding = 0
    editor.adjustsFontForContentSizeCategory = true
    editor.keyboardDismissMode = .none
    placeholder.isAccessibilityElement = false
    placeholder.isUserInteractionEnabled = false
    placeholder.adjustsFontForContentSizeCategory = true
    addSubview(editor)
    addSubview(placeholder)
    applyTextStyle()
    let tap = UITapGestureRecognizer(target: self, action: #selector(onTap(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = self
    editor.addGestureRecognizer(tap)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    editor.frame = bounds
    let lineHeight = palette.font.lineHeight
    let textInset = verticalAlignment == "center" ? max(0, (bounds.height - lineHeight) / 2) : 0
    editor.textContainerInset = UIEdgeInsets(top: textInset, left: 0, bottom: 0, right: 0)
    placeholder.frame = CGRect(x: 0, y: textInset, width: bounds.width, height: lineHeight)
    reportHeight()
  }

  private func applyTextStyle() {
    placeholder.font = palette.font
    editor.typingAttributes = palette.attributes
  }

  func setDocument(_ json: String) {
    guard let document = decode(json), let nextGeneration = document.generation, nextGeneration > generation else { return }
    generation = nextGeneration
    applying = true
    editor.attributedText = document.attributed(palette: palette)
    editor.undoManager?.removeAllActions(withTarget: self)
    editor.undoManager?.removeAllActions(withTarget: editor)
    applying = false
    scheduleSnapshot()
  }

  func blur() {
    editor.resignFirstResponder()
  }

  func focus(cursor: Int?) {
    guard editor.isEditable else { return }
    editor.becomeFirstResponder()
    if let cursor, editor.markedTextRange == nil,
       let range = ComposerProjection(editor.textStorage).nativeRange(start: cursor, end: cursor) { editor.selectedRange = range }
  }

  func replace(revision expected: Int, start: Int, end: Int, json: String) -> Bool {
    guard isCurrent(expected), editor.isEditable,
          let document = decode(json),
          let range = ComposerProjection(editor.textStorage).nativeRange(start: start, end: end) else { return false }
    let insertion = document.attributed(palette: palette)
    change(range, to: insertion, selection: NSRange(location: range.location + insertion.length, length: 0))
    return true
  }

  func isCurrent(_ expected: Int) -> Bool { expected == revision && !pendingSnapshot && editor.markedTextRange == nil }

  private func change(_ range: NSRange, to insertion: NSAttributedString, selection: NSRange) {
    let previous = editor.textStorage.attributedSubstring(from: range)
    let previousSelection = editor.selectedRange
    editor.undoManager?.registerUndo(withTarget: self) { target in
      target.change(NSRange(location: range.location, length: insertion.length), to: previous, selection: previousSelection)
    }
    editor.textStorage.replaceCharacters(in: range, with: insertion)
    editor.selectedRange = selection
    applyTextStyle()
    scheduleSnapshot()
  }

  func textViewDidBeginEditing(_ textView: UITextView) { onFocusChange(["focused": true]); scheduleSnapshot() }
  func textViewDidEndEditing(_ textView: UITextView) { onFocusChange(["focused": false]); scheduleSnapshot() }
  func textViewDidChange(_ textView: UITextView) { scheduleSnapshot() }
  func textViewDidChangeSelection(_ textView: UITextView) {
    if editor.markedTextRange == nil { applyTextStyle() }
    scheduleSnapshot()
  }

  private func scheduleSnapshot() {
    guard !pendingSnapshot, !applying else { return }
    pendingSnapshot = true
    DispatchQueue.main.async { [weak self] in self?.publish() }
  }

  private func publish() {
    pendingSnapshot = false
    let projection = ComposerProjection(editor.textStorage)
    let document = projection.document
    let selection = editor.selectedRange
    let start = min(selection.location, projection.offsets.count - 1)
    let end = start + min(selection.length, projection.offsets.count - 1 - start)
    revision += 1
    onSnapshot(["generation": generation, "revision": revision, "text": document.text, "mentions": (document.mentions ?? []).map(\.payload),
                "start": projection.offsets[start], "end": projection.offsets[end], "composing": editor.markedTextRange != nil])
    placeholder.isHidden = !document.text.isEmpty
    reportHeight()
  }

  private func reportHeight() {
    guard bounds.width > 0 else { return }
    let height = ceil(editor.sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height)
    guard height != lastHeight else { return }
    lastHeight = height
    onContentHeight(["height": height])
  }

  private func decode(_ json: String) -> ComposerDocument? {
    try? JSONDecoder().decode(ComposerDocument.self, from: Data(json.utf8))
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

  @objc private func onTap(_ recognizer: UITapGestureRecognizer) {
    let point = recognizer.location(in: editor)
    let layout = editor.layoutManager
    let glyph = layout.glyphIndex(for: point, in: editor.textContainer)
    guard glyph < layout.numberOfGlyphs,
          layout.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: editor.textContainer).contains(point) else { return }
    let index = layout.characterIndexForGlyph(at: glyph)
    guard index < editor.textStorage.length,
          let attachment = editor.textStorage.attribute(.attachment, at: index, effectiveRange: nil) as? ComposerAttachment else { return }
    onMentionPress(attachment.reference.payload)
  }
}
