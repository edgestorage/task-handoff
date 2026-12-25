package expo.modules.taskhandoffnotifications;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.interfaces.ECPrivateKey;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.time.Instant;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.bouncycastle.math.ec.rfc8032.Ed25519;
import org.json.JSONArray;
import org.json.JSONObject;

final class NotificationEnvelope {
  private static byte[] decode(String value) {
    byte[] bytes = Base64.getUrlDecoder().decode(value);
    if (!encode(bytes).equals(value)) throw new IllegalArgumentException();
    return bytes;
  }

  static String encode(byte[] value) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
  }

  private static byte[] input(Object... values) throws Exception {
    return new JSONArray(values).toString().getBytes(StandardCharsets.UTF_8);
  }

  static JSONObject open(JSONObject envelope, JSONObject grant, ECPrivateKey key) throws Exception {
    String sender = grant.getString("senderPublicKey");
    String installation = grant.getString("installationId");
    long revision = grant.getLong("grantRevision");
    String expiry = envelope.getString("expiresAt");
    Instant deadline = Instant.parse(expiry);
    if (!sender.equals(envelope.getString("senderPublicKey")) || !installation.equals(envelope.getString("installationId"))
        || revision != envelope.getLong("grantRevision") || !deadline.isAfter(Instant.now())
        || deadline.isAfter(Instant.parse(grant.getString("expiresAt")))) throw new SecurityException();
    String delivery = envelope.getString("deliveryKey");
    String ciphertext = envelope.getString("ciphertext");
    byte[] proof = input("task-handoff:notification", "2026-12-24", sender, installation, revision, delivery, expiry, ciphertext);
    byte[] signature = decode(envelope.getString("signature"));
    byte[] publicKey = decode(sender);
    if (signature.length != 64 || publicKey.length != 32 || !Ed25519.verify(signature, 0, publicKey, 0, proof, 0, proof.length)) {
      throw new SecurityException();
    }
    String[] parts = ciphertext.split("\\.", -1);
    if (parts.length != 5 || !parts[1].isEmpty()) throw new SecurityException();
    JSONObject header = new JSONObject(new String(decode(parts[0]), StandardCharsets.UTF_8));
    JSONObject ephemeral = header.getJSONObject("epk");
    if (!"ECDH-ES".equals(header.getString("alg")) || !"A256GCM".equals(header.getString("enc"))
        || !"EC".equals(ephemeral.getString("kty")) || !"P-256".equals(ephemeral.getString("crv"))) throw new SecurityException();
    ECPoint point = new ECPoint(new BigInteger(1, decode(ephemeral.getString("x"))), new BigInteger(1, decode(ephemeral.getString("y"))));
    KeyAgreement exchange = KeyAgreement.getInstance("ECDH");
    exchange.init(key);
    exchange.doPhase(KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(point, key.getParams())), true);
    MessageDigest digest = MessageDigest.getInstance("SHA-256");
    digest.update(new byte[]{0, 0, 0, 1});
    digest.update(exchange.generateSecret());
    digest.update(new byte[]{0, 0, 0, 7});
    digest.update("A256GCM".getBytes(StandardCharsets.US_ASCII));
    digest.update(new byte[]{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0});
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(digest.digest(), "AES"), new GCMParameterSpec(128, decode(parts[2])));
    cipher.updateAAD(parts[0].getBytes(StandardCharsets.US_ASCII));
    byte[] encrypted = decode(parts[3]);
    byte[] tag = decode(parts[4]);
    if (tag.length != 16) throw new SecurityException();
    byte[] combined = java.util.Arrays.copyOf(encrypted, encrypted.length + tag.length);
    System.arraycopy(tag, 0, combined, encrypted.length, tag.length);
    JSONObject payload = new JSONObject(new String(cipher.doFinal(combined), StandardCharsets.UTF_8));
    String expected = encode(digest.digest(input("task-handoff:delivery", sender, installation, revision, payload.getString("id"))));
    if (!expected.equals(delivery) || payload.getString("instanceId").isEmpty() || payload.getString("sessionId").isEmpty()) {
      throw new SecurityException();
    }
    return payload;
  }
}
