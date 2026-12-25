import CryptoKit
import Foundation

struct ActivityRegistration: Codable, Equatable {
  var senderPublicKey: String
  var installationId: String
  var grantRevision: Int
  var expiresAt: String
  var origin: String
}

struct ActivityPreview: Decodable {
  let title: String
  let message: String
  static let grantName = "activity.preview.grant"
  private static let keyName = "activity.preview.key"

  static func key(create: Bool) throws -> P256.KeyAgreement.PrivateKey {
    if let bytes = try? NotificationVault.data(keyName) {
      return try P256.KeyAgreement.PrivateKey(rawRepresentation: bytes)
    }
    guard create else { throw NotificationFailure.unavailable }
    let key = P256.KeyAgreement.PrivateKey()
    try NotificationVault.put(keyName, key.rawRepresentation)
    return key
  }

  static func open(_ props: [String: Any]) throws -> ActivityPreview {
    let grant = try JSONDecoder().decode(ActivityRegistration.self, from: NotificationVault.data(grantName))
    return try verify(props, grant: grant, key: key(create: false))
  }

  static func verify(_ props: [String: Any], grant: ActivityRegistration, key: P256.KeyAgreement.PrivateKey) throws -> ActivityPreview {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let expiry = formatter.date(from: grant.expiresAt), expiry > Date(),
          let revision = props["revision"] as? Int, let active = props["activeCount"] as? Int,
          let waiting = props["waitingCount"] as? Int, let approval = props["approval"] as? Bool,
          let preview = props["preview"] as? String, let proof = props["previewProof"] as? String
      else { throw NotificationFailure.invalid }
    let fields: [Any] = ["task-handoff:activity", "2026-12-24", "state", grant.senderPublicKey,
      grant.installationId, grant.grantRevision, grant.expiresAt, revision, active, waiting, approval,
      props["unreadCount"] as? Int ?? 0, preview]
    let bytes = try JSONSerialization.data(withJSONObject: fields, options: .withoutEscapingSlashes)
    let sender = try Curve25519.Signing.PublicKey(rawRepresentation: Data(notificationBase64: grant.senderPublicKey))
    guard try sender.isValidSignature(Data(notificationBase64: proof), for: bytes) else { throw NotificationFailure.invalid }
    return try JSONDecoder().decode(Self.self, from: NotificationEnvelope.decrypt(preview, key: key))
  }
}
