import Foundation
import Security
import CryptoKit

enum NotificationVault {
  struct ReadFailure: Error {
    let status: OSStatus
  }

  struct Entry: Codable {
    let grant: NotificationGrant
    let alias: String
    let preview: Bool
  }

  private static func query(_ name: String) throws -> [String: Any] {
    let groupKey = name.hasPrefix("activity.preview.") ? "ExpoWidgetsAppGroupIdentifier" : "NotificationKeychainGroup"
    guard let group = Bundle.main.object(forInfoDictionaryKey: groupKey) as? String,
          !group.isEmpty else { throw NotificationFailure.unavailable }
    return [kSecClass as String: kSecClassGenericPassword, kSecAttrAccessGroup as String: group,
      kSecAttrAccount as String: name, kSecAttrService as String: "taskhandoff.push"]
  }

  static func remove(_ name: String) throws {
    let status = SecItemDelete(try query(name) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw NotificationFailure.unavailable }
  }

  static func put(_ name: String, _ data: Data) throws {
    var record = try query(name)
    let attributes = [kSecValueData as String: data as Any,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly] as [String: Any]
    let status = SecItemUpdate(record as CFDictionary, attributes as CFDictionary)
    if status == errSecSuccess { return }
    record.merge(attributes) { _, value in value }
    guard status == errSecItemNotFound, SecItemAdd(record as CFDictionary, nil) == errSecSuccess
      else { throw NotificationFailure.unavailable }
  }

  static func data(_ name: String) throws -> Data {
    guard let bytes = try existingData(name) else { throw NotificationFailure.unavailable }
    return bytes
  }

  static func existingData(_ name: String) throws -> Data? {
    var request = try query(name)
    request[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let bytes = result as? Data else { throw ReadFailure(status: status) }
    return bytes
  }

  static func open(_ raw: Any?) throws -> (NotificationEnvelope, NotificationPayload, Bool) {
    guard let raw, JSONSerialization.isValidJSONObject(raw) else { throw NotificationFailure.invalid }
    let bytes = try JSONSerialization.data(withJSONObject: raw, options: .withoutEscapingSlashes)
    guard bytes.count <= 3584 else { throw NotificationFailure.invalid }
    let envelope = try JSONDecoder().decode(NotificationEnvelope.self, from: bytes)
    let entry = try JSONDecoder().decode(Entry.self, from: data("grant." + envelope.senderPublicKey))
    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: data("key." + entry.alias))
    return (envelope, try envelope.open(grant: entry.grant, key: key), entry.preview)
  }
}
