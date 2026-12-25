import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var handler: ((UNNotificationContent) -> Void)?
  private var fallback: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    lock.lock()
    handler = contentHandler
    fallback = request.content
    lock.unlock()
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      finish(nil)
      return
    }
    if let (_, payload, preview) = try? NotificationVault.open(content.userInfo["envelope"]), preview {
      content.title = payload.title
      content.body = payload.message
    } else if Locale.preferredLanguages.first?.hasPrefix("zh") == true {
      content.body = "收到新的 Agent 通知"
    }
    finish(content)
  }

  override func serviceExtensionTimeWillExpire() { finish(nil) }

  private func finish(_ content: UNNotificationContent?) {
    lock.lock()
    let completion = handler
    let result = content ?? fallback
    handler = nil
    fallback = nil
    lock.unlock()
    if let result { completion?(result) }
  }
}
