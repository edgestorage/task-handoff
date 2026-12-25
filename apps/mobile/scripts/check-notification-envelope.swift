import CryptoKit
import Foundation

@main struct NotificationEnvelopeCheck {
  struct Fixture: Decodable {
    let grant: NotificationGrant
    let envelope: NotificationEnvelope
    let secret: String
  }

  static func main() throws {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let fixture = try JSONDecoder().decode(Fixture.self, from: input)
    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: Data(notificationBase64: fixture.secret))
    do {
      let payload = try fixture.envelope.open(grant: fixture.grant, key: key)
      print(payload.message)
    } catch {
      print("rejected")
    }
  }
}
