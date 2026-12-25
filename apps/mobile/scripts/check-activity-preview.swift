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
    let props = try JSONSerialization.jsonObject(with: Data(fixture.props.utf8)) as? [String: Any] ?? [:]
    do {
      print(try ActivityPreview.verify(props, grant: fixture.grant, key: key).message)
    } catch {
      print("rejected")
    }
  }
}
