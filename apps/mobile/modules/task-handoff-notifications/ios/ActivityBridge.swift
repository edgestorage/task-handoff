import ActivityKit
import CryptoKit
import Foundation

private struct LiveActivityAttributes: ActivityAttributes {
  var url: String?
  struct ContentState: Codable, Hashable {
    var name: String
    var props: String
  }
}

private final class NoActivityRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@available(iOS 17.2, *)
actor ActivityBridge {
  static let shared = ActivityBridge()
  private typealias Live = Activity<LiveActivityAttributes>
  private let grantName = "activity.grant"
  private let keyName = "activity.signing"
  private let sequenceName = "activity.sequence"
  private var pendingPreview: P256.KeyAgreement.PrivateKey?
  private var observing = Set<String>()
  private var queue = ActivityTokenQueue()
  private var uploads: Task<Void, Never>?
  private var retry: Task<Void, Never>?
  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForRequest = 8
    return URLSession(configuration: config, delegate: NoActivityRedirect(), delegateQueue: nil)
  }()

  private func key() throws -> Curve25519.Signing.PrivateKey {
    if let bytes = try NotificationVault.existingData(keyName) { return try Curve25519.Signing.PrivateKey(rawRepresentation: bytes) }
    let key = Curve25519.Signing.PrivateKey()
    try NotificationVault.put(keyName, key.rawRepresentation)
    return key
  }

  private func current() -> ActivityRegistration? {
    guard let data = try? NotificationVault.data(grantName) else { return nil }
    return try? JSONDecoder().decode(ActivityRegistration.self, from: data)
  }

  func registration(reuse: Bool) throws -> [String: String]? {
    pendingPreview = nil
    guard ActivityAuthorizationInfo().areActivitiesEnabled, let token = Live.pushToStartToken else { return nil }
    if ActivityPreview.diagnosticsEnabled {
      for activity in Live.activities { diagnose(activity.content.state) }
    }
    var registration = ["token": hex(token), "tokenKey": try key().publicKey.rawRepresentation.notificationBase64]
    if Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") != nil {
      let preview: P256.KeyAgreement.PrivateKey
      if reuse {
        guard let record = try ActivityPreviewStore.shared().load(), record.grant == current() else { return nil }
        preview = record.key
      } else {
        preview = P256.KeyAgreement.PrivateKey()
        pendingPreview = preview
      }
      let bytes = preview.publicKey.x963Representation
      registration["previewX"] = bytes[1...32].notificationBase64
      registration["previewY"] = bytes[33...64].notificationBase64
    }
    return registration
  }

  func configure(_ json: String?) async throws {
    let next = try json.map { try JSONDecoder().decode(ActivityRegistration.self, from: Data($0.utf8)) }
    let store = Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") != nil ? try ActivityPreviewStore.shared() : nil
    let preview = pendingPreview
    pendingPreview = nil
    if let next, current() == next {
      if let store, try store.load()?.grant != next { throw ActivityPreview.Failure.grant }
      queue.resume()
      flush(next)
      return
    }
    try store?.remove()
    if store != nil {
      try NotificationVault.remove("activity.preview.grant")
      try NotificationVault.remove("activity.preview.key")
    }
    try NotificationVault.remove(grantName)
    retry?.cancel()
    uploads?.cancel()
    uploads = nil
    queue = ActivityTokenQueue()
    for activity in Live.activities where activity.content.state.name == "TaskStatusActivity" {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    if let next {
      guard let url = URL(string: next.origin), url.scheme == "https", url.host != nil, url.user == nil,
        url.password == nil, url.path.isEmpty, url.query == nil, url.fragment == nil else { throw NotificationFailure.invalid }
      try NotificationVault.put(grantName, JSONEncoder().encode(next))
      if let store {
        guard let preview else { throw ActivityPreview.Failure.key }
        try store.save(next, key: preview)
      }
    }
  }

  func observe(_ changed: @escaping @Sendable () -> Void) {
    for activity in Live.activities { watch(activity) }
    Task {
      for await activity in Live.activityUpdates { watch(activity) }
    }
    Task {
      for await token in Live.pushToStartTokenUpdates {
        enqueue(nil, token)
        changed()
      }
    }
    Task {
      for await _ in ActivityAuthorizationInfo().activityEnablementUpdates { changed() }
    }
  }

  private func diagnose(_ state: LiveActivityAttributes.ContentState) {
    guard ActivityPreview.diagnosticsEnabled, state.name == "TaskStatusActivity",
      let props = try? JSONSerialization.jsonObject(with: Data(state.props.utf8)) as? [String: Any],
      props["generation"] != nil else { return }
    _ = ActivityPreview.resolve(props, source: .app)
  }

  private func watch(_ activity: Live) {
    let content = activity.content.state
    guard content.name == "TaskStatusActivity", let props = try? JSONSerialization.jsonObject(with: Data(content.props.utf8)) as? [String: Any],
          let generation = props["generation"] as? String, observing.insert(activity.id).inserted else { return }
    guard let owner = current() else {
      Task { await activity.end(nil, dismissalPolicy: .immediate) }
      observing.remove(activity.id)
      return
    }
    let diagnostics = ActivityPreview.diagnosticsEnabled ? Task {
      diagnose(content)
      for await update in activity.contentUpdates { diagnose(update.state) }
    } : nil
    let tokens = Task {
      var last = activity.pushToken
      if let last, !Task.isCancelled, current() == owner { enqueue(generation, last) }
      for await token in activity.pushTokenUpdates {
        guard !Task.isCancelled, current() == owner else { break }
        if token != last { enqueue(generation, token); last = token }
      }
    }
    Task {
      for await state in activity.activityStateUpdates {
        if state == .ended || state == .dismissed {
          if current() == owner {
            if state == .dismissed { enqueue(generation, nil) }
            else { queue.discard(generation) }
          }
          break
        }
      }
      diagnostics?.cancel()
      tokens.cancel()
      observing.remove(activity.id)
    }
  }

  private func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

  private func enqueue(_ generation: String?, _ data: Data?) {
    guard let owner = current() else { return }
    queue.enqueue(generation, data)
    flush(owner)
  }

  private func flush(_ owner: ActivityRegistration) {
    retry?.cancel()
    retry = nil
    guard uploads == nil, let next = queue.next else { return }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let expiry = formatter.date(from: owner.expiresAt), expiry > Date(), current() == owner else {
      queue = ActivityTokenQueue()
      return
    }
    if next.due > .now {
      retry = Task {
        do { try await Task.sleep(until: next.due, clock: .continuous) } catch { return }
        if !Task.isCancelled { flush(owner) }
      }
      return
    }
    uploads = Task {
      guard !Task.isCancelled else { return }
      let status = try? await report(owner, next.generation, next.token.map(hex))
      guard !Task.isCancelled else { return }
      uploads = nil
      queue.complete(next, status: status)
      flush(owner)
    }
  }

  private func report(_ grant: ActivityRegistration, _ generation: String?, _ token: String?) async throws -> Int {
    let sequence = (try NotificationVault.existingData(sequenceName).map { try JSONDecoder().decode(Int.self, from: $0) } ?? 0) + 1
    try NotificationVault.put(sequenceName, JSONEncoder().encode(sequence))
    let proof: [Any] = ["task-handoff:activity", "2026-12-24", "token", grant.senderPublicKey, grant.installationId,
      grant.grantRevision, grant.expiresAt, sequence, generation as Any, token as Any]
    let bytes = try JSONSerialization.data(withJSONObject: proof, options: .withoutEscapingSlashes)
    let body: [String: Any] = ["senderPublicKey": grant.senderPublicKey, "installationId": grant.installationId,
      "grantRevision": grant.grantRevision, "expiresAt": grant.expiresAt, "sequence": sequence, "generation": generation as Any,
      "token": token as Any, "signature": try key().signature(for: bytes).notificationBase64]
    guard let url = URL(string: grant.origin + "/api/v1/notifications/activity/token") else { throw NotificationFailure.invalid }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (_, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw NotificationFailure.invalid }
    return http.statusCode
  }
}
