package com.margelo.nitro.app.phonenative

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.margelo.nitro.renderer.AndroidHost
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Encrypts what the app keeps on the phone (finding 13: the session token and project data). nitro-mmkv 0.4.0 can't
 * open an encrypted store, so each value is sealed here before it is written.
 *
 * The storage key is 32 random bytes made once. It is kept in SharedPreferences wrapped (AES-GCM) by a key that never
 * leaves the Android Keystore, and unwrapped once per launch, so sealing itself is plain in-memory AES-GCM (fast on
 * weak phones; a Keystore call per value would not be). Sealed text: "s1:" + base64(12-byte IV + ciphertext + tag).
 */
internal object Sealer {
  private const val ALIAS = "aquilla.storage.wrap"
  private const val PREFS = "aquilla.phone"
  private const val WRAPPED = "storageKey"
  private const val PREFIX = "s1:"
  private val random = SecureRandom()

  @Volatile private var key: SecretKey? = null
  @Volatile private var failed = false

  @Synchronized
  fun key(): SecretKey? {
    key?.let { return it }
    if (failed) return null
    key = runCatching { load() }.getOrNull()
    if (key == null) failed = true
    return key
  }

  private fun load(): SecretKey {
    val prefs = AndroidHost.context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val wrap = store.getKey(ALIAS, null) as? SecretKey
    val wrapped = prefs.getString(WRAPPED, null)
    if (wrap != null && wrapped != null) {
      // A key that can't be unwrapped (the Keystore was reset) is replaced: what it sealed is unreadable either way,
      // and the app then reads those values as missing
      runCatching { return SecretKeySpec(decrypt(wrap, Base64.decode(wrapped, Base64.NO_WRAP)), "AES") }
    }
    val wrapKey = wrap ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build(),
      )
      generateKey()
    }
    val raw = ByteArray(32).also { random.nextBytes(it) }
    val sealedKey = encrypt(wrapKey, raw, null)
    // commit, not apply: a key used before it is saved would seal values nothing could open after a crash
    check(prefs.edit().putString(WRAPPED, Base64.encodeToString(sealedKey, Base64.NO_WRAP)).commit()) { "The storage key couldn't be saved" }
    return SecretKeySpec(raw, "AES")
  }

  /** IV first, then ciphertext + tag. The Keystore picks its own IV; in-memory keys get a random one. */
  private fun encrypt(k: SecretKey, plain: ByteArray, iv: ByteArray?): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    if (iv == null) cipher.init(Cipher.ENCRYPT_MODE, k) else cipher.init(Cipher.ENCRYPT_MODE, k, GCMParameterSpec(128, iv))
    val body = cipher.doFinal(plain)
    return cipher.iv + body
  }

  private fun decrypt(k: SecretKey, sealed: ByteArray): ByteArray {
    require(sealed.size > 12 + 16) { "Not sealed" }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, sealed, 0, 12))
    return cipher.doFinal(sealed, 12, sealed.size - 12)
  }

  fun seal(text: String): String {
    val k = key() ?: throw IllegalStateException("This phone has no storage key")
    val iv = ByteArray(12).also { random.nextBytes(it) }
    return PREFIX + Base64.encodeToString(encrypt(k, text.toByteArray(Charsets.UTF_8), iv), Base64.NO_WRAP)
  }

  fun open(sealed: String): String {
    val k = key() ?: throw IllegalStateException("This phone has no storage key")
    require(sealed.startsWith(PREFIX)) { "Not sealed" }
    return String(decrypt(k, Base64.decode(sealed.substring(PREFIX.length), Base64.NO_WRAP)), Charsets.UTF_8)
  }
}
