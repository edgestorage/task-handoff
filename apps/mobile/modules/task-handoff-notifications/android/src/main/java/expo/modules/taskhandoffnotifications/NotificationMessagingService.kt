package expo.modules.taskhandoffnotifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import java.util.UUID
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

internal const val PUSH_EXTRA = "expo.modules.taskhandoffnotifications.envelope"

internal fun postPush(context: Context, identity: String, title: String, body: String, sound: Boolean, envelope: String? = null) {
  if (Build.VERSION.SDK_INT < 26) return
  val manager = context.getSystemService(NotificationManager::class.java)
  if (!manager.areNotificationsEnabled()) return
  val channelId = if (sound) "agent-alerts" else "agent-silent"
  val label = context.getString(if (sound) R.string.th_notification_channel else R.string.th_notification_silent)
  manager.createNotificationChannel(NotificationChannel(channelId, label, NotificationManager.IMPORTANCE_HIGH).apply {
    if (!sound) { setSound(null, null); enableVibration(false) }
  })
  val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
  intent.action = "${context.packageName}.notification.$identity"
  intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
  if (envelope != null) intent.putExtra(PUSH_EXTRA, envelope)
  val tap = PendingIntent.getActivity(context, identity.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  val notification = Notification.Builder(context, channelId).setContentTitle(title).setContentText(body)
    .setStyle(Notification.BigTextStyle().bigText(body)).setSmallIcon(android.R.drawable.ic_dialog_info)
    .setContentIntent(tap).setAutoCancel(true).build()
  manager.notify(identity, 1, notification)
}

class NotificationMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    NotificationVault.preferences(this).edit().putString("tokenVersion", UUID.randomUUID().toString()).apply()
    TaskHandoffNotificationsModule.notifyTokenChanged?.invoke()
  }

  override fun onMessageReceived(message: RemoteMessage) {
    if (Build.VERSION.SDK_INT < 26) return
    val raw = message.data["envelope"] ?: return
    val opened = NotificationVault.open(this, raw) ?: return
    if (!NotificationVault.claim(opened.identity)) return
    val title = if (opened.preview) opened.payload.getString("title") else "TaskHandoff"
    val body = if (opened.preview) opened.payload.getString("message") else getString(R.string.th_notification_generic)
    postPush(this, opened.identity, title, body, message.data["sound"] == "true", raw)
  }
}
