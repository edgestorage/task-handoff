import CryptoKit
import Foundation

enum NotificationFailure: Error { case invalid, unavailable }

extension Data {
  init(notificationBase64 value: String) throws {
    let normalized = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    guard let data = Data(base64Encoded: normalized + String(repeating: "=", count: (4 - normalized.count % 4) % 4)),
          data.notificationBase64 == value else { throw NotificationFailure.invalid }
    self = data
  }

  var notificationBase64: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

struct NotificationGrant: Codable {
  struct PublicKey: Codable {
    let x: String
    let y: String
  }
  let senderPublicKey: String
  let installationId: String
  let grantRevision: Int
  let expiresAt: String
  let encryptionKey: PublicKey
}

struct NotificationPayload: Decodable {
  let id: String
  let instanceId: String
  let sessionId: String
  let title: String
  let message: String
}

struct NotificationEnvelope: Decodable {
  private struct Header: Decodable {
    struct EphemeralKey: Decodable { let kty, crv, x, y: String }
    let alg, enc: String
    let epk: EphemeralKey
  }
  let senderPublicKey: String
  let installationId: String
  let grantRevision: Int
  let expiresAt: String
  let deliveryKey: String
  let ciphertext: String
  let signature: String

  private func canonical(_ parts: [Any]) throws -> Data {
    try JSONSerialization.data(withJSONObject: parts, options: .withoutEscapingSlashes)
  }

  private func date(_ value: String) throws -> Date {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let result = formatter.date(from: value) else { throw NotificationFailure.invalid }
    return result
  }

  func open(grant: NotificationGrant, key: P256.KeyAgreement.PrivateKey, now: Date = Date()) throws -> NotificationPayload {
    let expiry = try date(expiresAt)
    let publicBytes = key.publicKey.x963Representation
    guard expiry > now, expiry <= (try date(grant.expiresAt)), senderPublicKey == grant.senderPublicKey,
          installationId == grant.installationId, grantRevision == grant.grantRevision,
          publicBytes[1...32].notificationBase64 == grant.encryptionKey.x,
          publicBytes[33...64].notificationBase64 == grant.encryptionKey.y else { throw NotificationFailure.invalid }
    let proof = try canonical(["task-handoff:notification", "2026-12-24", senderPublicKey,
      installationId, grantRevision, deliveryKey, expiresAt, ciphertext])
    let sender = try Curve25519.Signing.PublicKey(rawRepresentation: Data(notificationBase64: senderPublicKey))
    guard try sender.isValidSignature(Data(notificationBase64: signature), for: proof) else { throw NotificationFailure.invalid }
    let plaintext = try Self.decrypt(ciphertext, key: key)
    let payload = try JSONDecoder().decode(NotificationPayload.self, from: plaintext)
    let input = try canonical(["task-handoff:delivery", senderPublicKey, installationId, grantRevision, payload.id])
    guard !payload.id.isEmpty, !payload.instanceId.isEmpty, !payload.sessionId.isEmpty,
          Data(SHA256.hash(data: input)).notificationBase64 == deliveryKey else { throw NotificationFailure.invalid }
    return payload
  }

  static func decrypt(_ ciphertext: String, key: P256.KeyAgreement.PrivateKey) throws -> Data {
    let parts = ciphertext.components(separatedBy: ".")
    guard parts.count == 5, parts[1].isEmpty else { throw NotificationFailure.invalid }
    let header = try JSONDecoder().decode(Header.self, from: Data(notificationBase64: parts[0]))
    guard header.alg == "ECDH-ES", header.enc == "A256GCM", header.epk.kty == "EC", header.epk.crv == "P-256"
      else { throw NotificationFailure.invalid }
    let peer = try P256.KeyAgreement.PublicKey(x963Representation: Data([4]) + Data(notificationBase64: header.epk.x)
      + Data(notificationBase64: header.epk.y))
    let shared = try key.sharedSecretFromKeyAgreement(with: peer)
    var derivation = Data([0, 0, 0, 1])
    shared.withUnsafeBytes { derivation.append(contentsOf: $0) }
    derivation += Data([0, 0, 0, 7]) + Data(header.enc.utf8) + Data(repeating: 0, count: 8) + Data([0, 0, 1, 0])
    let symmetric = SymmetricKey(data: SHA256.hash(data: derivation))
    let sealed = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: Data(notificationBase64: parts[2])),
      ciphertext: Data(notificationBase64: parts[3]), tag: Data(notificationBase64: parts[4]))
    return try AES.GCM.open(sealed, using: symmetric, authenticating: Data(parts[0].utf8))
  }
}
