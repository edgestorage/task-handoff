package expo.modules.taskhandoffnotifications;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.interfaces.ECPrivateKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Base64;
import org.json.JSONObject;

final class NotificationEnvelopeCheck {
  public static void main(String[] arguments) throws Exception {
    JSONObject fixture = new JSONObject(new String(System.in.readAllBytes(), StandardCharsets.UTF_8));
    byte[] encoded = Base64.getDecoder().decode(fixture.getString("privateKey"));
    ECPrivateKey key = (ECPrivateKey) KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(encoded));
    try {
      System.out.println(NotificationEnvelope.open(fixture.getJSONObject("envelope"), fixture.getJSONObject("grant"), key).getString("message"));
    } catch (SecurityException rejected) {
      System.out.println("rejected");
    }
  }
}
