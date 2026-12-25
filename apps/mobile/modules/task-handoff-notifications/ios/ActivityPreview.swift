import CryptoKit
import Foundation
import OSLog

struct ActivityRegistration: Codable, Equatable {
  var senderPublicKey: String
  var installationId: String
  var grantRevision: Int
  var expiresAt: String
  var origin: String
}

struct ActivityPreviewStore {
  private struct Record: Codable {
    let grant: ActivityRegistration
    let key: Data
  }

  let container: URL
  private var directory: URL { container.appendingPathComponent("Library/Application Support/ActivityPreview", isDirectory: true) }
  private var file: URL { directory.appendingPathComponent("grant-v1") }

  static func shared() throws -> Self {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String,
          let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
      else { throw ActivityPreview.Failure.container }
    return Self(container: container)
  }

  func save(_ grant: ActivityRegistration, key: P256.KeyAgreement.PrivateKey) throws {
    var folder = directory
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    let bytes = try PropertyListEncoder().encode(Record(grant: grant, key: key.rawRepresentation))
    try bytes.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  func remove() throws {
    do { try FileManager.default.removeItem(at: file) }
    catch CocoaError.fileNoSuchFile { return }
  }

  func load() throws -> (grant: ActivityRegistration, key: P256.KeyAgreement.PrivateKey)? {
    let data: Data
    do { data = try Data(contentsOf: file) }
    catch CocoaError.fileReadNoSuchFile { return nil }
    guard let record = try? PropertyListDecoder().decode(Record.self, from: data),
          let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: record.key) else { return nil }
    return (record.grant, key)
  }
}

struct ActivityPreview: Decodable {
  enum Failure: String, Error {
    case missingPreview, container, grant, key, expired, fields, signature, decryption, payload
  }

  let title: String
  let message: String
  private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "TaskHandoff", category: "ActivityPreview")
  private static let diagnostics = (Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String)
    .flatMap { $0 == "group.com.taskhandoff.mobile.staging" ? UserDefaults(suiteName: $0) : nil }
  private static let enabledKey = "activity.preview.diagnostics.enabled"

  enum Source: String, CaseIterable {
    case app, widget
    var logKey: String { "activity.preview.diagnostics." + rawValue }
  }

  static func setDiagnostics(_ enabled: Bool, defaults: UserDefaults? = diagnostics) {
    defaults?.set(enabled, forKey: enabledKey)
    if !enabled {
      for source in Source.allCases { defaults?.removeObject(forKey: source.logKey) }
    }
  }

  static var diagnosticsEnabled: Bool { diagnostics?.bool(forKey: enabledKey) == true }

  static func resolve(_ props: [String: Any], source: Source) -> ActivityPreview? {
    let revision = props["revision"] as? Int ?? 0
    let result: ActivityPreview?
    let stage: String
    var status = 0
    do {
      result = try open(props, store: ActivityPreviewStore.shared())
      stage = "opened"
    } catch {
      result = nil
      stage = (error as? Failure)?.rawValue ?? "read"
      status = (error as NSError).code
    }
    if diagnosticsEnabled, let diagnostics {
      let title = result?.title.isEmpty == false
      let message = result?.message.isEmpty == false
      logger.notice("revision=\(revision, privacy: .public) stage=\(stage, privacy: .public) status=\(status, privacy: .public) title=\(title, privacy: .public) message=\(message, privacy: .public)")
      record(props, source: source, stage: stage, status: status, preview: result, defaults: diagnostics)
    }
    return result
  }

  static func record(_ props: [String: Any], source: Source, stage: String, status: Int, preview: ActivityPreview?, defaults: UserDefaults) {
    guard source == .app, defaults.bool(forKey: enabledKey) else { return }
    var entries = defaults.stringArray(forKey: source.logKey) ?? []
    let summary = "revision=\(props["revision"] as? Int ?? 0) active=\(props["activeCount"] as? Int ?? 0) unread=\(props["unreadCount"] as? Int ?? 0) "
      + "stage=\(stage) status=\(status) title=\(preview?.title.isEmpty == false) message=\(preview?.message.isEmpty == false)"
    guard entries.last?.hasSuffix(summary) != true else { return }
    entries.append("\(ISO8601DateFormatter().string(from: Date())) \(summary)")
    defaults.set(Array(entries.suffix(16)), forKey: source.logKey)
  }

  static func open(_ props: [String: Any], store: ActivityPreviewStore) throws -> ActivityPreview {
    guard props["preview"] != nil else { throw Failure.missingPreview }
    guard let record = try store.load() else { throw Failure.grant }
    return try verify(props, grant: record.grant, key: record.key)
  }

  static func verify(_ props: [String: Any], grant: ActivityRegistration, key: P256.KeyAgreement.PrivateKey) throws -> ActivityPreview {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let expiry = formatter.date(from: grant.expiresAt), expiry > Date() else { throw Failure.expired }
    guard let revision = props["revision"] as? Int, let active = props["activeCount"] as? Int,
          let waiting = props["waitingCount"] as? Int, let approval = props["approval"] as? Bool,
          let preview = props["preview"] as? String, let proof = props["previewProof"] as? String
      else { throw Failure.fields }
    let fields: [Any] = ["task-handoff:activity", "2026-12-24", "state", grant.senderPublicKey,
      grant.installationId, grant.grantRevision, grant.expiresAt, revision, active, waiting, approval,
      props["unreadCount"] as? Int ?? 0, preview]
    let bytes = try JSONSerialization.data(withJSONObject: fields, options: .withoutEscapingSlashes)
    let sender = try Curve25519.Signing.PublicKey(rawRepresentation: Data(notificationBase64: grant.senderPublicKey))
    guard let signature = try? Data(notificationBase64: proof), sender.isValidSignature(signature, for: bytes) else { throw Failure.signature }
    guard let plaintext = try? NotificationEnvelope.decrypt(preview, key: key) else { throw Failure.decryption }
    guard let decoded = try? JSONDecoder().decode(Self.self, from: plaintext) else { throw Failure.payload }
    return decoded
  }
}
