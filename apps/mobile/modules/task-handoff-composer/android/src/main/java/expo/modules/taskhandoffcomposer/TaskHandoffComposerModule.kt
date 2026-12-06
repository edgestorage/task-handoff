package expo.modules.taskhandoffcomposer

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.InputMethodManager
import android.view.inputmethod.TextAttribute
import android.widget.EditText
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject

class TaskHandoffComposerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TaskHandoffComposer")
    View(TaskHandoffComposerView::class) {
      Events("onSnapshot", "onFocusChange", "onContentHeight", "onMentionPress", "onMenuKey")
      Prop("document") { view: TaskHandoffComposerView, document: String -> view.setDocument(document) }
      Prop("editable") { view: TaskHandoffComposerView, editable: Boolean -> view.editor.isEnabled = editable }
      Prop("placeholder") { view: TaskHandoffComposerView, placeholder: String -> view.editor.hint = placeholder }
      Prop("inputLabel") { view: TaskHandoffComposerView, label: String -> view.editor.contentDescription = label }
      Prop("verticalAlignment") { view: TaskHandoffComposerView, alignment: String ->
        view.editor.gravity = (if (alignment == "center") Gravity.CENTER_VERTICAL else Gravity.TOP) or Gravity.START
      }
      Prop("textColor") { view: TaskHandoffComposerView, color: Color -> view.editor.setTextColor(color.toArgb()) }
      Prop("placeholderColor") { view: TaskHandoffComposerView, color: Color -> view.editor.setHintTextColor(color.toArgb()) }
      Prop("chipTextColor") { view: TaskHandoffComposerView, color: Color -> view.palette.text = color.toArgb(); view.editor.invalidate() }
      Prop("chipBackgroundColor") { view: TaskHandoffComposerView, color: Color -> view.palette.background = color.toArgb(); view.editor.invalidate() }
      Prop("menuOpen") { view: TaskHandoffComposerView, open: Boolean -> view.menuOpen = open }
      AsyncFunction("blurInput") { view: TaskHandoffComposerView -> view.blur() }
      AsyncFunction("focusInput") { view: TaskHandoffComposerView, cursor: Int? -> view.focus(cursor) }
      AsyncFunction("isCurrent") { view: TaskHandoffComposerView, revision: Int -> view.isCurrent(revision) }
      AsyncFunction("replaceRange") { view: TaskHandoffComposerView, revision: Int, start: Int, end: Int, replacement: String ->
        view.replace(revision, start, end, replacement)
      }
    }
  }
}

class TaskHandoffComposerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private data class HistoryEntry(val document: ComposerDocument, val start: Int, val end: Int)

  internal val palette = ComposerPalette(Color.BLUE, Color.LTGRAY, resources.displayMetrics.density)
  private val onSnapshot by EventDispatcher<Map<String, Any>>()
  private val onFocusChange by EventDispatcher<Map<String, Any>>()
  private val onContentHeight by EventDispatcher<Map<String, Any>>()
  private val onMentionPress by EventDispatcher<Map<String, Any>>()
  private val onMenuKey by EventDispatcher<Map<String, Any>>()
  internal var menuOpen = false
  private val undo = ArrayDeque<HistoryEntry>()
  private val redo = ArrayDeque<HistoryEntry>()
  private var revision = 0
  private var generation = -1
  private var applying = false
  private var pendingSnapshot = false
  private var lastHeight = -1
  private var compositionUpdate = false
  private var firstCompositionEdit = false

  internal val editor: EditText = object : EditText(context) {
    override fun onSelectionChanged(start: Int, end: Int) {
      super.onSelectionChanged(start, end)
      if (parent != null) scheduleSnapshot()
    }

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
      val connection = super.onCreateInputConnection(outAttrs) ?: return null
      return object : InputConnectionWrapper(connection, false) {
        override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean =
          composingEdit(true) { super.setComposingText(text, newCursorPosition) }

        override fun setComposingText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean =
          composingEdit(true) { super.setComposingText(text, newCursorPosition, textAttribute) }

        override fun setComposingRegion(start: Int, end: Int): Boolean =
          composingEdit(true) { super.setComposingRegion(start, end) }

        override fun setComposingRegion(start: Int, end: Int, textAttribute: TextAttribute?): Boolean =
          composingEdit(true) { super.setComposingRegion(start, end, textAttribute) }

        override fun finishComposingText(): Boolean {
          val finished = super.finishComposingText()
          scheduleSnapshot()
          return finished
        }

        override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean =
          composingEdit(false) { super.commitText(text, newCursorPosition) }

        override fun commitText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean =
          composingEdit(false) { super.commitText(text, newCursorPosition, textAttribute) }
      }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
      if (menuOpen && !composing() && event.hasNoModifiers() && event.deviceId != KeyCharacterMap.VIRTUAL_KEYBOARD) {
        val key = when (keyCode) {
          KeyEvent.KEYCODE_DPAD_UP -> "previous"
          KeyEvent.KEYCODE_DPAD_DOWN -> "next"
          KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_TAB -> "select"
          KeyEvent.KEYCODE_ESCAPE -> "close"
          else -> null
        }
        if (key != null) {
          onMenuKey(mapOf("key" to key))
          return true
        }
      }
      return super.onKeyDown(keyCode, event)
    }

    override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean = when {
      event.isCtrlPressed && keyCode == KeyEvent.KEYCODE_Z -> { restoreHistory(event.isShiftPressed); true }
      event.isCtrlPressed && keyCode == KeyEvent.KEYCODE_Y -> { restoreHistory(true); true }
      else -> super.onKeyShortcut(keyCode, event)
    }

    override fun onTextContextMenuItem(id: Int): Boolean {
      if (id == android.R.id.undo || id == android.R.id.redo) {
        restoreHistory(id == android.R.id.redo)
        return true
      }
      if (id == android.R.id.copy || id == android.R.id.cut) {
        val start = minOf(selectionStart, selectionEnd)
        val end = maxOf(selectionStart, selectionEnd)
        if (start < 0 || end <= start) return false
        val text = ComposerProjection(editableText, start, end).document.text
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(null, text))
        if (id == android.R.id.cut && isEnabled) editableText.delete(start, end)
        return true
      }
      return super.onTextContextMenuItem(id)
    }

    override fun performClick(): Boolean {
      super.performClick()
      return true
    }
  }

  init {
    editor.setBackgroundColor(Color.TRANSPARENT)
    editor.setPadding(0, 0, 0, 0)
    editor.gravity = Gravity.TOP or Gravity.START
    editor.includeFontPadding = false
    editor.textSize = 16f
    editor.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
    editor.setOnFocusChangeListener { _, focused -> onFocusChange(mapOf("focused" to focused)); scheduleSnapshot() }
    editor.setOnTouchListener { _, event ->
      if (event.actionMasked == MotionEvent.ACTION_UP && event.eventTime - event.downTime < 250) previewAt(event)
      false
    }
    editor.addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) {
        if (!applying && (count != 0 || after != 0) && (!compositionUpdate || firstCompositionEdit) && !composing()) {
          push(undo, historyEntry())
          redo.clear()
        }
      }
      override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit
      override fun afterTextChanged(text: Editable?) { if (!applying) scheduleSnapshot() }
    })
    addView(editor, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    palette.maxWidth = (right - left).coerceAtLeast(1)
    editor.layout(0, 0, right - left, bottom - top)
    reportHeight()
  }

  fun setDocument(json: String) {
    val document = ComposerDocument.decode(json) ?: return
    val nextGeneration = JSONObject(json).optInt("generation", -1)
    if (nextGeneration <= generation) return
    generation = nextGeneration
    undo.clear()
    redo.clear()
    setHistoryEntry(HistoryEntry(document, document.text.length, document.text.length))
  }

  fun blur() {
    editor.clearFocus()
    context.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(editor.windowToken, 0)
  }

  fun focus(cursor: Int?) {
    if (!editor.isEnabled) return
    editor.requestFocus()
    if (cursor != null && !composing()) ComposerProjection(editor.editableText).nativeOffset(cursor)?.let { editor.setSelection(it) }
    context.getSystemService(InputMethodManager::class.java).showSoftInput(editor, InputMethodManager.SHOW_IMPLICIT)
  }

  fun replace(expected: Int, start: Int, end: Int, json: String): Boolean {
    if (!editor.isEnabled || !isCurrent(expected)) return false
    val projection = ComposerProjection(editor.editableText)
    val lower = projection.nativeOffset(start) ?: return false
    val upper = projection.nativeOffset(end) ?: return false
    if (upper < lower) return false
    val insertion = ComposerDocument.decode(json)?.attributed(palette) ?: return false
    editor.editableText.replace(lower, upper, insertion)
    editor.setSelection(lower + insertion.length)
    scheduleSnapshot()
    return true
  }

  fun isCurrent(expected: Int) = expected == revision && !pendingSnapshot && !composing()

  private fun composing(): Boolean = BaseInputConnection.getComposingSpanStart(editor.editableText) >= 0

  private inline fun composingEdit(marking: Boolean, edit: () -> Boolean): Boolean {
    val wasComposing = composing()
    compositionUpdate = marking || wasComposing
    firstCompositionEdit = marking && !wasComposing
    try { return edit() }
    finally { compositionUpdate = false; scheduleSnapshot() }
  }

  private fun historyEntry(): HistoryEntry {
    val projection = ComposerProjection(editor.editableText)
    return HistoryEntry(projection.document, offset(projection, editor.selectionStart), offset(projection, editor.selectionEnd))
  }

  private fun offset(projection: ComposerProjection, native: Int) = projection.offsets[native.coerceIn(0, projection.offsets.lastIndex)]

  private fun push(history: ArrayDeque<HistoryEntry>, entry: HistoryEntry) {
    if (history.lastOrNull() == entry) return
    if (history.size >= 32) history.removeFirst()
    history.addLast(entry)
  }

  private fun restoreHistory(forward: Boolean) {
    if (!editor.isEnabled || composing()) return
    val source = if (forward) redo else undo
    val destination = if (forward) undo else redo
    val entry = source.removeLastOrNull() ?: return
    push(destination, historyEntry())
    setHistoryEntry(entry)
  }

  private fun setHistoryEntry(entry: HistoryEntry) {
    applying = true
    try {
      editor.setText(entry.document.attributed(palette))
      val projection = ComposerProjection(editor.editableText)
      val start = projection.nativeOffset(entry.start) ?: 0
      val end = projection.nativeOffset(entry.end) ?: start
      editor.setSelection(start, end)
    } finally { applying = false }
    scheduleSnapshot()
  }

  private fun scheduleSnapshot() {
    if (pendingSnapshot || applying) return
    pendingSnapshot = true
    post {
      pendingSnapshot = false
      val current = historyEntry()
      onSnapshot(mapOf("generation" to generation, "revision" to ++revision, "text" to current.document.text, "mentions" to current.document.mentions.map { it.payload() },
        "start" to current.start, "end" to current.end, "composing" to composing()))
      reportHeight()
    }
  }

  private fun reportHeight() {
    val height = editor.layout?.height ?: return
    if (height == lastHeight) return
    lastHeight = height
    onContentHeight(mapOf("height" to height / palette.density))
  }

  private fun previewAt(event: MotionEvent) {
    val layout = editor.layout ?: return
    val y = event.y + editor.scrollY - editor.totalPaddingTop
    val x = event.x + editor.scrollX - editor.totalPaddingLeft
    if (y < 0 || y >= layout.height) return
    val line = layout.getLineForVertical(y.toInt())
    val storage = editor.editableText
    val chips = storage.getSpans(layout.getLineStart(line), layout.getLineEnd(line), ComposerChip::class.java)
    val chip = chips.firstOrNull {
      val start = storage.getSpanStart(it)
      if (layout.getLineForOffset(start) != line) return@firstOrNull false
      val startX = layout.getPrimaryHorizontal(start)
      val endX = layout.getPrimaryHorizontal(start + 1)
      x >= minOf(startX, endX) && x < maxOf(startX, endX)
    } ?: return
    onMentionPress(chip.reference.payload())
  }
}
