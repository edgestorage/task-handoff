import CryptoKit
import ExpoModulesCore
import UserNotifications

private final class PushState {
  static let shared = PushState()
  var registration: Promise?
  var generation = 0
  var pendingOpen: [String: String]?
  var emit: ((String) -> Void)?
  var seen = [String]()

  func claim(_ identity: String) -> Bool {
    if seen.contains(identity) { return false }
    seen.append(identity)
    if seen.count > 256 { seen.removeFirst() }
    return true
  }
}

public final class TaskHandoffPushSubscriber: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    if Bundle.main.object(forInfoDictionaryKey: "NotificationKeychainGroup") != nil {
      UNUserNotificationCenter.current().delegate = self
      if #available(iOS 17.2, *), Bundle.main.object(forInfoDictionaryKey: "ExpoWidgets_EnablePushNotifications") as? Bool == true {
        Task { await ActivityBridge.shared.observe { DispatchQueue.main.async { PushState.shared.emit?("activityChanged") } } }
      }
      if UserDefaults.standard.bool(forKey: "pushRegistered") { application.registerForRemoteNotifications() }
    }
    return true
  }

  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    let token = deviceToken.map { String(format: "%02x", $0) }.joined()
    let fingerprint = Data(SHA256.hash(data: deviceToken)).notificationBase64
    let defaults = UserDefaults.standard
    let previous = defaults.string(forKey: "pushFingerprint")
    defaults.set(fingerprint, forKey: "pushFingerprint")
    if let previous, previous != fingerprint { PushState.shared.emit?("tokenChanged") }
    defaults.set(true, forKey: "pushRegistered")
    PushState.shared.registration?.resolve(token)
    PushState.shared.registration = nil
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    PushState.shared.registration?.reject("PUSH_UNAVAILABLE", "APNs registration failed.")
    PushState.shared.registration = nil
  }

  public nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    let content = notification.request.content
    let opened = try? NotificationVault.open(content.userInfo["envelope"])
    DispatchQueue.main.async {
      if let (envelope, payload, _) = opened, !PushState.shared.claim(envelope.senderPublicKey + ":" + payload.id) {
        completionHandler([])
      } else {
        completionHandler([.banner, .list, .sound])
      }
    }
  }

  public nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void) {
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
          let (envelope, payload, _) = try? NotificationVault.open(response.notification.request.content.userInfo["envelope"])
      else { completionHandler(); return }
    DispatchQueue.main.async {
      PushState.shared.pendingOpen = ["senderPublicKey": envelope.senderPublicKey, "grantRevision": String(envelope.grantRevision),
        "instanceId": payload.instanceId, "sessionId": payload.sessionId, "id": payload.id]
      PushState.shared.emit?("opened")
      completionHandler()
    }
  }
}

public final class TaskHandoffNotificationsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskHandoffNotifications")
    Constants(["configured": Bundle.main.object(forInfoDictionaryKey: "NotificationKeychainGroup") != nil])
    Events("opened", "tokenChanged", "activityChanged")
    Function("setActivityDiagnostics") { (enabled: Bool) in ActivityPreview.setDiagnostics(enabled) }
    AsyncFunction("activityRegistration") { (reuse: Bool) async throws -> [String: String]? in
      guard #available(iOS 17.2, *), Bundle.main.object(forInfoDictionaryKey: "ExpoWidgets_EnablePushNotifications") as? Bool == true else { return nil }
      return try await ActivityBridge.shared.registration(reuse: reuse)
    }
    AsyncFunction("configureActivity") { (json: String?) async throws in
      if #available(iOS 17.2, *) { try await ActivityBridge.shared.configure(json) }
    }
    OnCreate { PushState.shared.emit = { [weak self] event in self?.sendEvent(event, [:]) } }
    OnDestroy { PushState.shared.emit = nil }
    AsyncFunction("token") { (promise: Promise) in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { allowed, _ in
        DispatchQueue.main.async {
          guard allowed else { promise.reject("PUSH_DENIED", "Notifications not allowed."); return }
          guard PushState.shared.registration == nil else { promise.reject("PUSH_BUSY", "Registration in progress."); return }
          PushState.shared.registration = promise
          PushState.shared.generation += 1
          let generation = PushState.shared.generation
          UIApplication.shared.registerForRemoteNotifications()
          DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
            guard PushState.shared.generation == generation else { return }
            PushState.shared.registration?.reject("PUSH_TIMEOUT", "Registration timed out.")
            PushState.shared.registration = nil
          }
        }
      }
    }
    AsyncFunction("generateKey") { (alias: String) throws -> [String: String] in
      let key = P256.KeyAgreement.PrivateKey()
      try NotificationVault.put("key." + alias, key.rawRepresentation)
      let bytes = key.publicKey.x963Representation
      return ["kty": "EC", "crv": "P-256", "x": bytes[1...32].notificationBase64, "y": bytes[33...64].notificationBase64]
    }
    AsyncFunction("configure") { (alias: String, json: String, preview: Bool) throws in
      let grant = try JSONDecoder().decode(NotificationGrant.self, from: Data(json.utf8))
      let entry = NotificationVault.Entry(grant: grant, alias: alias, preview: preview)
      try NotificationVault.put("grant." + grant.senderPublicKey, JSONEncoder().encode(entry))
    }
    AsyncFunction("remove") { (alias: String, sender: String) throws in
      if !sender.isEmpty, let bytes = try? NotificationVault.data("grant." + sender),
         try JSONDecoder().decode(NotificationVault.Entry.self, from: bytes).alias == alias {
        try NotificationVault.remove("grant." + sender)
      }
      try NotificationVault.remove("key." + alias)
    }
    AsyncFunction("claim") { (identity: String) in PushState.shared.claim(identity) }.runOnQueue(.main)
    AsyncFunction("presented") { (identity: String) in PushState.shared.seen.contains(identity) }.runOnQueue(.main)
    AsyncFunction("takeOpened") { () -> [String: String]? in
      defer { PushState.shared.pendingOpen = nil }
      return PushState.shared.pendingOpen
    }.runOnQueue(.main)
    AsyncFunction("tokenVersion") { UserDefaults.standard.string(forKey: "pushFingerprint") }
    AsyncFunction("test") { (message: String, sound: Bool) async throws in
      let content = UNMutableNotificationContent()
      content.title = "TaskHandoff"
      content.body = message
      if sound { content.sound = .default }
      try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "notification-test", content: content, trigger: nil))
    }
  }
}
