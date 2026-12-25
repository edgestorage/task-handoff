package expo.modules.taskhandoffnotifications

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

internal data class OpenedPush(val sender: String, val revision: Long, val payload: JSONObject, val preview: Boolean) {
  val identity get() = "$sender:${payload.getString("id")}"
  fun route() = mapOf("senderPublicKey" to sender, "grantRevision" to revision.toString(),
    "instanceId" to payload.getString("instanceId"), "sessionId" to payload.getString("sessionId"), "id" to payload.getString("id"))
}

internal object NotificationVault {
  private val seen = linkedSetOf<String>()
  @Synchronized fun presented(identity: String) = seen.contains(identity)
  @Synchronized fun claim(identity: String): Boolean {
    if (!seen.add(identity)) return false
    if (seen.size > 256) seen.remove(seen.first())
    return true
  }

  fun preferences(context: Context) = context.getSharedPreferences("taskhandoff.push", Context.MODE_PRIVATE)
  private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  private fun keyName(alias: String) = "taskhandoff.push.$alias"

  fun generate(context: Context, alias: String): Map<String, String> {
    val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val secret = KeyGenerator.getInstance("AES", "AndroidKeyStore").apply {
      init(KeyGenParameterSpec.Builder(keyName(alias), KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
    }.generateKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, secret)
    val wrapped = cipher.iv + cipher.doFinal(pair.private.encoded)
    check(preferences(context).edit().putString(keyName(alias), NotificationEnvelope.encode(wrapped)).commit())
    val point = (pair.public as ECPublicKey).w
    fun coordinate(bytes: ByteArray) = NotificationEnvelope.encode((ByteArray(32) + bytes).takeLast(32).toByteArray())
    return mapOf("kty" to "EC", "crv" to "P-256", "x" to coordinate(point.affineX.toByteArray()), "y" to coordinate(point.affineY.toByteArray()))
  }

  fun configure(context: Context, alias: String, json: String, preview: Boolean) {
    val grant = JSONObject(json)
    val entry = JSONObject().put("grant", grant).put("alias", alias).put("preview", preview)
    check(preferences(context).edit().putString("grant.${grant.getString("senderPublicKey")}", entry.toString()).commit())
  }

  fun remove(context: Context, alias: String, sender: String) {
    val prefs = preferences(context)
    val edit = prefs.edit().remove(keyName(alias))
    if (prefs.getString("grant.$sender", null)?.let { JSONObject(it).getString("alias") } == alias) edit.remove("grant.$sender")
    keyStore().deleteEntry(keyName(alias))
    check(edit.commit())
  }

  fun open(context: Context, raw: String): OpenedPush? = runCatching {
    require(raw.toByteArray().size <= 3584)
    val envelope = JSONObject(raw)
    val sender = envelope.getString("senderPublicKey")
    val prefs = preferences(context)
    val entry = JSONObject(prefs.getString("grant.$sender", null) ?: return null)
    val name = keyName(entry.getString("alias"))
    val secret = keyStore().getKey(name, null) as SecretKey
    val wrapped = Base64.getUrlDecoder().decode(prefs.getString(name, null) ?: return null)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, wrapped, 0, 12))
    val privateKey = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(cipher.doFinal(wrapped, 12, wrapped.size - 12))) as ECPrivateKey
    val grant = entry.getJSONObject("grant")
    OpenedPush(sender, grant.getLong("grantRevision"), NotificationEnvelope.open(envelope, grant, privateKey), entry.getBoolean("preview"))
  }.getOrNull()
}
