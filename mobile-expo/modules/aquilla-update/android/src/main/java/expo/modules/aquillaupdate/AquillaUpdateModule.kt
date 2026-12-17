package expo.modules.aquillaupdate

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

// Test builds update themselves from an APK (data/selfUpdate.ts), as the NitroUI app's PhoneNative does
// (HybridPhoneNative.kt canSelfUpdate / downloadUpdate / installUpdate): download into cache/updates with progress,
// then hand it to Android's installer. Only a build whose manifest asks for REQUEST_INSTALL_PACKAGES can (test
// builds, app.config.js); every call refuses otherwise.
class AquillaUpdateModule : Module() {
  @Volatile private var downloaded = 0L
  @Volatile private var downloadSize = -1L
  @Volatile private var isDownloading = false

  private val context: Context get() = requireNotNull(appContext.reactContext).applicationContext

  private fun canSelfUpdate(): Boolean {
    val asked = runCatching {
      context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions
    }.getOrNull() ?: return false
    return asked.contains("android.permission.REQUEST_INSTALL_PACKAGES")
  }

  override fun definition() = ModuleDefinition {
    Name("AquillaUpdate")

    Function("canSelfUpdate") { canSelfUpdate() }

    /** This build's versionCode (0 if unknown). */
    Function("versionCode") {
      runCatching {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode.toDouble() else @Suppress("DEPRECATION") info.versionCode.toDouble()
      }.getOrDefault(0.0)
    }

    /** 0 to 1, or -1 while the size isn't known. */
    Function("updateProgress") {
      if (downloadSize <= 0) -1.0 else (downloaded.toDouble() / downloadSize).coerceIn(0.0, 1.0)
    }

    AsyncFunction("downloadUpdate") { url: String, fileName: String, promise: Promise ->
      if (!canSelfUpdate()) return@AsyncFunction promise.reject("ERR_AQUILLA_UPDATE", "This build can't update itself.", null)
      if (isDownloading) return@AsyncFunction promise.reject("ERR_AQUILLA_UPDATE", "A download is already running.", null)
      isDownloading = true
      downloaded = 0
      downloadSize = -1
      val directory = File(context.cacheDir, "updates").apply { mkdirs() }
      Thread {
        try {
          // Only the newest build is kept
          directory.listFiles()?.forEach { it.delete() }
          val target = File(directory, File(fileName).name)
          val part = File(directory, target.name + ".part")
          val connection = URL(url).openConnection() as HttpURLConnection
          connection.connectTimeout = 15_000
          connection.readTimeout = 30_000
          try {
            if (connection.responseCode !in 200..299) throw Error("The update page answered ${connection.responseCode}.")
            downloadSize = connection.contentLengthLong
            connection.inputStream.use { input ->
              part.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                  val n = input.read(buffer)
                  if (n < 0) break
                  output.write(buffer, 0, n)
                  downloaded += n
                }
              }
            }
          } finally {
            connection.disconnect()
          }
          if (downloadSize > 0 && part.length() != downloadSize) throw Error("The download stopped early.")
          if (!part.renameTo(target)) throw Error("The download couldn't be saved.")
          promise.resolve(target.absolutePath)
        } catch (e: Throwable) {
          promise.reject("ERR_AQUILLA_UPDATE", e.message ?: e.toString(), e)
        } finally {
          isDownloading = false
        }
      }.start()
    }

    /** 'installing' (the installer opened), 'needs-permission' (Android's "Allow from this source" opened), 'unavailable'. */
    Function("installUpdate") { path: String ->
      if (!canSelfUpdate()) return@Function "unavailable"
      val activity = appContext.currentActivity ?: return@Function "unavailable"
      if (!activity.packageManager.canRequestPackageInstalls()) {
        activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
        return@Function "needs-permission"
      }
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.aquillaupdate.files", File(path))
      activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      })
      "installing"
    }
  }
}
