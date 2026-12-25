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
  private var observing = Set<String>()
  private var uploads: Task<Void, Never>?
  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForRequest = 8
    return URLSession(configuration: config, delegate: NoActivityRedirect(), delegateQueue: nil)
  }()

  private func key() throws -> Curve25519.Signing.PrivateKey {
    if let bytes = try? NotificationVault.data(keyName) { return try Curve25519.Signing.PrivateKey(rawRepresentation: bytes) }
    let key = Curve25519.Signing.PrivateKey()
    try NotificationVault.put(keyName, key.rawRepresentation)
    return key
  }

  private func current() -> ActivityRegistration? {
    guard let data = try? NotificationVault.data(grantName) else { return nil }
    return try? JSONDecoder().decode(ActivityRegistration.self, from: data)
  }

  func registration() throws -> [String: String]? {
    guard ActivityAuthorizationInfo().areActivitiesEnabled, let token = Live.pushToStartToken else { return nil }
    var registration = ["token": hex(token), "tokenKey": try key().publicKey.rawRepresentation.notificationBase64]
    if let preview = try? ActivityPreview.key(create: true) {
      let bytes = preview.publicKey.x963Representation
      registration["previewX"] = bytes[1...32].notificationBase64
      registration["previewY"] = bytes[33...64].notificationBase64
    }
    return registration
  }

  func configure(_ json: String?) async throws {
    let next = try json.map { try JSONDecoder().decode(ActivityRegistration.self, from: Data($0.utf8)) }
    guard current() != next else { return }
    if Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") != nil {
      try NotificationVault.remove(ActivityPreview.grantName)
    }
    try NotificationVault.remove(grantName)
    for activity in Live.activities where activity.content.state.name == "TaskStatusActivity" {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    if let next {
      guard let url = URL(string: next.origin), url.scheme == "https", url.host != nil, url.user == nil,
        url.password == nil, url.path.isEmpty, url.query == nil, url.fragment == nil else { throw NotificationFailure.invalid }
      let bytes = try JSONEncoder().encode(next)
      try NotificationVault.put(grantName, bytes)
      if (try? ActivityPreview.key(create: false)) != nil {
        try NotificationVault.put(ActivityPreview.grantName, bytes)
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

  private func watch(_ activity: Live) {
    let content = activity.content.state
    guard content.name == "TaskStatusActivity", let props = try? JSONSerialization.jsonObject(with: Data(content.props.utf8)) as? [String: Any],
          let generation = props["generation"] as? String, observing.insert(activity.id).inserted else { return }
    guard let owner = current() else {
      Task { await activity.end(nil, dismissalPolicy: .immediate) }
      observing.remove(activity.id)
      return
    }
    let tokens = Task {
      var last = activity.pushToken
      if let last { enqueue(generation, last) }
      for await token in activity.pushTokenUpdates {
        guard current() == owner else { break }
        if token != last { enqueue(generation, token); last = token }
      }
    }
    Task {
      for await state in activity.activityStateUpdates {
        if state == .ended || state == .dismissed {
          if current() == owner && state == .dismissed { enqueue(generation, nil) }
          break
        }
      }
      tokens.cancel()
      observing.remove(activity.id)
    }
  }

  private func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

  private func enqueue(_ generation: String?, _ data: Data?) {
    guard let owner = current() else { return }
    let prior = uploads
    uploads = Task {
      await prior?.value
      guard current() == owner else { return }
      do { try await report(owner, generation, data.map(hex)) } catch { return }
    }
  }

  private func report(_ grant: ActivityRegistration, _ generation: String?, _ token: String?) async throws {
    let sequence = ((try? JSONDecoder().decode(Int.self, from: NotificationVault.data(sequenceName))) ?? 0) + 1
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
    for attempt in 0..<3 {
      guard current() == grant else { return }
      if let (_, response) = try? await session.data(for: request), let http = response as? HTTPURLResponse,
        http.statusCode < 500 && http.statusCode != 429 { return }
      try await Task.sleep(for: .seconds(1 << attempt))
    }
  }
}
