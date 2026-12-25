import CryptoKit
import Foundation

@main struct ActivityPreviewCheck {
  struct Fixture: Decodable {
    let grant: ActivityRegistration
    let props: String
    let secret: String
  }

  static func main() throws {
    let fixture = try JSONDecoder().decode(Fixture.self, from: FileHandle.standardInput.readDataToEndOfFile())
    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: Data(notificationBase64: fixture.secret))
    checkDiagnostics()
    let props = try JSONSerialization.jsonObject(with: Data(fixture.props.utf8)) as? [String: Any] ?? [:]
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = ActivityPreviewStore(container: folder)
    try store.remove()
    try store.save(fixture.grant, key: key)
    try store.remove()
    do {
      _ = try ActivityPreview.open(props, store: store)
      preconditionFailure("Revoked grant opened")
    } catch ActivityPreview.Failure.grant {}
    var expired = fixture.grant
    expired.expiresAt = "2000-01-01T00:00:00.000Z"
    try store.save(expired, key: key)
    do {
      _ = try ActivityPreview.open(props, store: store)
      preconditionFailure("Expired grant opened")
    } catch ActivityPreview.Failure.expired {}
    try store.save(fixture.grant, key: key)
    do {
      let preview = try ActivityPreview.open(props, store: store)
      print(preview.title, preview.message, separator: "\n")
    } catch let failure as ActivityPreview.Failure {
      print(failure.rawValue)
    }
  }

  static func checkDiagnostics() {
    let suite = "taskhandoff.preview.test.\(ProcessInfo.processInfo.processIdentifier)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let preview = ActivityPreview(title: "sensitive-title", message: "sensitive-body")
    let widget = ActivityPreview.Source.widget.logKey
    let app = ActivityPreview.Source.app.logKey
    func sample(_ revision: Int, source: ActivityPreview.Source = .app) {
      ActivityPreview.record(["revision": revision, "preview": "sensitive-ciphertext", "previewProof": "sensitive-proof"],
        source: source, stage: "opened", status: 0, preview: preview, defaults: defaults)
    }
    sample(1)
    precondition(defaults.object(forKey: app) == nil)
    ActivityPreview.setDiagnostics(true, defaults: defaults)
    for revision in 1...20 { sample(revision) }
    sample(20)
    sample(20, source: .widget)
    let entries = defaults.stringArray(forKey: app) ?? []
    precondition(entries.count == 16 && entries.first?.contains("revision=5 ") == true)
    precondition(entries.last?.contains("title=true message=true") == true)
    precondition(!entries.joined().contains("sensitive-") && defaults.object(forKey: widget) == nil)
    ActivityPreview.setDiagnostics(false, defaults: defaults)
    precondition(defaults.object(forKey: widget) == nil && defaults.object(forKey: app) == nil)
  }

}
