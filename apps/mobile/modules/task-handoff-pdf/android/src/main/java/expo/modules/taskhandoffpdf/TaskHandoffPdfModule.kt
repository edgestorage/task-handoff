package expo.modules.taskhandoffpdf

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

class TaskHandoffPdfModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TaskHandoffPdf")

    AsyncFunction("renderPage") { uri: String, index: Int ->
      val cache = requireNotNull(appContext.reactContext).cacheDir.canonicalFile
      val document = File(requireNotNull(Uri.parse(uri).path)).canonicalFile
      val directory = requireNotNull(document.parentFile)
      require(directory.parentFile == cache && directory.name.startsWith("repository-preview-") && document.name == "document.pdf")
      ParcelFileDescriptor.open(document, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
        PdfRenderer(descriptor).use { renderer ->
          renderer.openPage(index).use { page ->
            val scale = 2048.0 / max(page.width, page.height)
            val bitmap = Bitmap.createBitmap(max(1, (page.width * scale).roundToInt()), max(1, (page.height * scale).roundToInt()), Bitmap.Config.ARGB_8888)
            try {
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              val target = File(directory, "${UUID.randomUUID()}.png")
              target.outputStream().use { stream -> check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) }
              mapOf("uri" to Uri.fromFile(target).toString(), "count" to renderer.pageCount)
            } finally {
              bitmap.recycle()
            }
          }
        }
      }
    }
  }
}
