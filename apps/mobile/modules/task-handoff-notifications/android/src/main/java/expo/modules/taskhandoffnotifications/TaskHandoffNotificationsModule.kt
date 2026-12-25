package expo.modules.taskhandoffnotifications

import android.app.NotificationManager
import android.os.Build
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TaskHandoffNotificationsModule : Module() {
  companion object {
    @Volatile internal var notifyTokenChanged: (() -> Unit)? = null
  }

  private val context get() = requireNotNull(appContext.reactContext).applicationContext
  private var pending: String? = null

  private fun canRegisterForPush(): Boolean =
    Build.VERSION.SDK_INT >= 26 &&
      FirebaseApp.getApps(context).any { it.name == FirebaseApp.DEFAULT_APP_NAME } &&
      GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS

  override fun definition() = ModuleDefinition {
    Name("TaskHandoffNotifications")
    Constant("configured") { canRegisterForPush() }
    Events("opened", "tokenChanged")
    OnCreate { notifyTokenChanged = { sendEvent("tokenChanged", emptyMap<String, Any>()) } }
    OnDestroy { notifyTokenChanged = null }
    OnNewIntent { intent ->
      intent.getStringExtra(PUSH_EXTRA)?.let { raw ->
        pending = raw
        intent.removeExtra(PUSH_EXTRA)
        sendEvent("opened", emptyMap<String, Any>())
      }
    }
    AsyncFunction("token") { promise: Promise ->
      if (!canRegisterForPush()) {
        promise.reject("PUSH_UNAVAILABLE", "FCM unavailable.", null)
      } else if (!context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
        promise.reject("PUSH_DENIED", "Notifications not allowed.", null)
      } else {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
          if (task.isSuccessful) promise.resolve(task.result)
          else promise.reject("PUSH_UNAVAILABLE", "FCM registration failed.", null)
        }
      }
    }
    AsyncFunction("generateKey") { alias: String -> NotificationVault.generate(context, alias) }
    AsyncFunction("configure") { alias: String, json: String, preview: Boolean -> NotificationVault.configure(context, alias, json, preview) }
    AsyncFunction("remove") { alias: String, sender: String -> NotificationVault.remove(context, alias, sender) }
    AsyncFunction("claim") { identity: String -> NotificationVault.claim(identity) }
    AsyncFunction("presented") { identity: String -> NotificationVault.presented(identity) }
    AsyncFunction("takeOpened") {
      val intent = appContext.currentActivity?.intent
      val raw = pending ?: intent?.getStringExtra(PUSH_EXTRA)
      pending = null
      intent?.removeExtra(PUSH_EXTRA)
      raw?.let { NotificationVault.open(context, it)?.route() }
    }
    AsyncFunction("tokenVersion") { NotificationVault.preferences(context).getString("tokenVersion", null) }
    AsyncFunction("test") { message: String, sound: Boolean -> postPush(context, "test", "TaskHandoff", message, sound) }
  }
}
