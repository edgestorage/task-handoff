package expo.modules.taskhandoffcomposer

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ReplacementSpan
import org.json.JSONObject
import kotlin.math.ceil

internal data class ComposerReference(val kind: String, val name: String, val path: String) {
  fun payload() = mapOf("kind" to kind, "name" to name, "path" to path)
}

internal data class ComposerMention(val start: Int, val end: Int, val reference: ComposerReference) {
  fun payload() = mapOf("start" to start, "end" to end, "reference" to reference.payload())
}

internal data class ComposerDocument(val text: String, val mentions: List<ComposerMention> = emptyList()) {
  fun attributed(palette: ComposerPalette): SpannableStringBuilder {
    val result = SpannableStringBuilder()
    var offset = 0
    for (mention in mentions) {
      if (mention.start < offset || mention.end <= mention.start || mention.end > text.length) continue
      result.append(text, offset, mention.start)
      val start = result.length
      result.append('\uFFFC')
      result.setSpan(ComposerChip(text.substring(mention.start, mention.end), mention.reference, palette), start, start + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      offset = mention.end
    }
    return result.append(text, offset, text.length)
  }

  companion object {
    fun decode(raw: String): ComposerDocument? = runCatching {
      val json = JSONObject(raw)
      val mentions = json.optJSONArray("mentions")
      ComposerDocument(json.getString("text"), List(mentions?.length() ?: 0) { index ->
        val mention = checkNotNull(mentions).getJSONObject(index)
        val reference = mention.getJSONObject("reference")
        ComposerMention(mention.getInt("start"), mention.getInt("end"), ComposerReference(reference.getString("kind"), reference.getString("name"), reference.getString("path")))
      })
    }.getOrNull()
  }
}

internal class ComposerProjection(storage: Spanned, start: Int = 0, end: Int = storage.length) {
  val offsets = IntArray(end - start + 1)
  val document: ComposerDocument

  init {
    val chips = storage.getSpans(start, end, ComposerChip::class.java).associateBy { storage.getSpanStart(it) }
    val text = StringBuilder()
    val mentions = mutableListOf<ComposerMention>()
    for (index in start until end) {
      val chip = chips[index]
      if (chip != null && storage.getSpanEnd(chip) == index + 1) {
        val from = text.length
        text.append(chip.label)
        mentions.add(ComposerMention(from, text.length, chip.reference))
      } else text.append(storage[index])
      offsets[index - start + 1] = text.length
    }
    document = ComposerDocument(text.toString(), mentions)
  }

  fun nativeOffset(offset: Int): Int? = offsets.binarySearch(offset).takeIf { it >= 0 }
}

internal class ComposerPalette(var text: Int, var background: Int, val density: Float, var maxWidth: Int = Int.MAX_VALUE)

internal class ComposerChip(val label: String, val reference: ComposerReference, private val palette: ComposerPalette) : ReplacementSpan() {
  init {
    if (Build.VERSION.SDK_INT >= 30) contentDescription = "${reference.name}, ${reference.path}"
  }

  override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, metrics: Paint.FontMetricsInt?): Int =
    ceil(paint.measureText(reference.name) + 27 * palette.density).toInt().coerceAtMost(palette.maxWidth)

  override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, baseline: Int, bottom: Int, paint: Paint) {
    val width = getSize(paint, text, start, end, null).toFloat()
    val scale = palette.density
    val render = android.text.TextPaint(paint)
    render.color = palette.background
    canvas.drawRoundRect(RectF(x, baseline + paint.ascent(), x + width, baseline + paint.descent()), 4 * scale, 4 * scale, render)
    render.color = palette.text
    val iconWidth = 10 * scale
    val iconHeight = if (reference.kind == "directory") 7 * scale else 11 * scale
    val iconX = x + 5 * scale
    val iconY = baseline + (paint.ascent() + paint.descent() - iconHeight) / 2
    render.style = Paint.Style.STROKE
    render.strokeWidth = scale
    if (width > 17 * scale) canvas.drawRoundRect(RectF(iconX, iconY, iconX + iconWidth, iconY + iconHeight), scale, scale, render)
    render.style = Paint.Style.FILL
    val name = TextUtils.ellipsize(reference.name, render, (width - 27 * scale).coerceAtLeast(0f), TextUtils.TruncateAt.END)
    canvas.drawText(name, 0, name.length, x + 20 * scale, baseline.toFloat(), render)
  }
}
