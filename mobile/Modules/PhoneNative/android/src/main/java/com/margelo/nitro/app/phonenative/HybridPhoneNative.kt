package com.margelo.nitro.app.phonenative

import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.app.Activity
import android.app.Application
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.os.Build
import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.util.TypedValue
import android.widget.EditText
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.AssetFonts
import com.margelo.nitro.renderer.HybridTextInputSpec
import com.margelo.nitro.renderer.HybridViewSpec
import com.margelo.nitro.renderer.NativeView
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.roundToInt

// The app's small native helpers (q268, q270). Every call arrives on the main Looper.
class HybridPhoneNative : HybridPhoneNativeSpec() {

  // q268: NitroUI 0.3.0's TextInput draws 17pt black system text with no props to change it. Its Android view is
  // an EditText, reachable through the renderer's public NativeView contract, so the font and colours are set here.
  // The renderer and this module compile into one Gradle module, so its internal font cache (AssetFonts) is in reach:
  // the same Typeface NitroUI's Text uses, whether the font came from the dev server or the app's resources.
  override fun styleTextInput(input: HybridTextInputSpec, style: TextInputStyle): Boolean {
    val view = (input as? NativeView)?.nativeState?.view as? EditText ?: return false
    val typeface: Typeface? = style.font?.let { name -> runCatching { AssetFonts.load(name) }.getOrNull() }
    if (typeface != null) view.typeface = typeface
    view.setTextSize(TypedValue.COMPLEX_UNIT_DIP, style.fontSize.toFloat())
    val density = view.resources.displayMetrics.density
    style.lineHeight?.let { points ->
      val px = (points * density).roundToInt()
      if (Build.VERSION.SDK_INT >= 28) view.lineHeight = px
      else view.setLineSpacing(px - view.paint.fontMetricsInt.let { it.descent - it.ascent }.toFloat(), 1f)
    }
    view.setTextColor(rgbaToArgb(style.color))
    view.setHintTextColor(rgbaToArgb(style.placeholderColor))
    style.accentColor?.let { rgba ->
      val accent = rgbaToArgb(rgba)
      view.highlightColor = (accent and 0x00ffffff) or 0x40000000
      if (Build.VERSION.SDK_INT >= 29) view.textCursorDrawable?.setTintList(ColorStateList.valueOf(accent))
    }
    (input as NativeView).nativeState.layoutNode.markDirty()
    return true
  }

  // q188: the grey suggested words continue the typed line inside the field (GhostText draws them in the field's
  // overlay, so they are never part of the value).
  override fun setGhostText(input: HybridTextInputSpec, ghost: String, color: Double, onAccept: Callback<() -> Unit>): Boolean {
    val native = input as? NativeView ?: return false
    val view = native.nativeState.view as? EditText ?: return false
    val text = GhostText.of(view)
    text.onHeightChange = { native.nativeState.layoutNode.markDirty() }
    text.update(ghost, rgbaToArgb(color)) { onAccept.callAndForget() }
    return true
  }

  override fun setSelection(input: HybridTextInputSpec, start: Double, end: Double): Boolean {
    val native = input as? NativeView ?: return false
    val view = native.nativeState.view as? EditText ?: return false
    val length = view.text?.length ?: 0
    view.setSelection(start.toInt().coerceIn(0, length), end.toInt().coerceIn(0, length))
    return true
  }

  override fun setInputKind(input: HybridTextInputSpec, kind: String): Boolean {
    val native = input as? NativeView ?: return false
    val view = native.nativeState.view as? EditText ?: return false
    val typeface = view.typeface
    if (kind == "password" || kind == "password-shown") {
      // Show/hide swaps only how the letters are drawn: the input type (and so the keyboard) and the caret stay put
      val start = view.selectionStart
      val end = view.selectionEnd
      val password = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      if (view.inputType != password) view.inputType = password
      view.transformationMethod = if (kind == "password") PasswordTransformationMethod.getInstance() else null
      view.typeface = typeface
      val length = view.text?.length ?: 0
      if (start >= 0 && end >= 0) view.setSelection(start.coerceIn(0, length), end.coerceIn(0, length))
      native.nativeState.layoutNode.markDirty()
      return true
    }
    view.inputType = when (kind) {
      "password" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      "email" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
      "number" -> InputType.TYPE_CLASS_NUMBER
      else -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
    }
    // Changing the input type resets the face on some versions; keep the app's font
    view.typeface = typeface
    native.nativeState.layoutNode.markDirty()
    return true
  }

  override fun setViewLabel(view: HybridViewSpec, label: String): Boolean {
    val native = view as? NativeView ?: return false
    val target = native.nativeState.view
    target.contentDescription = label
    target.importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES
    return true
  }

  override fun copyText(text: String) {
    val context = AndroidHost.context
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    clipboard.setPrimaryClip(ClipData.newPlainText("Aquilla", text))
  }

  override fun shareText(text: String, title: String?) {
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_TEXT, text)
      if (title != null) putExtra(Intent.EXTRA_SUBJECT, title)
    }
    openChooser(send, title)
  }

  // The file goes in cache/shared/, which the app manifest's FileProvider (…phonenative.files) exposes read-only to
  // the app the person picks. Each share replaces the last one's file of the same name.
  override fun shareFile(fileName: String, contents: String, mimeType: String, title: String?) {
    val context = AndroidHost.activity
    val directory = File(context.cacheDir, "shared").apply { mkdirs() }
    val file = File(directory, File(fileName).name)
    file.writeText(contents)
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.phonenative.files", file)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mimeType
      putExtra(Intent.EXTRA_STREAM, uri)
      if (title != null) putExtra(Intent.EXTRA_SUBJECT, title)
      clipData = ClipData.newRawUri(file.name, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    openChooser(send, title)
  }

  // Area 9: the system picker (Storage Access Framework), so no storage permission is needed. The launcher is
  // registered on the activity's result registry for one pick and unregistered when the result comes back.
  private var picks = 0

  override fun pickFiles(mimeTypes: Array<String>, multiple: Boolean, maxTextBytes: Double): Promise<Array<PickedFile>> {
    val promise = Promise<Array<PickedFile>>()
    val activity = AndroidHost.activity
    val types = if (mimeTypes.isEmpty()) arrayOf("*/*") else mimeTypes
    picks += 1
    var launcher: ActivityResultLauncher<Array<String>>? = null
    val done = { uris: List<Uri> ->
      launcher?.unregister()
      try {
        promise.resolve(uris.map { describe(it, maxTextBytes.toLong()) }.toTypedArray())
      } catch (e: Throwable) {
        promise.reject(e)
      }
    }
    launcher = if (multiple) {
      activity.activityResultRegistry.register("phonenative.pick.$picks", ActivityResultContracts.OpenMultipleDocuments()) { uris -> done(uris ?: emptyList()) }
    } else {
      activity.activityResultRegistry.register("phonenative.pick.$picks", ActivityResultContracts.OpenDocument()) { uri -> done(listOfNotNull(uri)) }
    }
    launcher.launch(types)
    return promise
  }

  private fun describe(uri: Uri, maxTextBytes: Long): PickedFile {
    val resolver = AndroidHost.activity.contentResolver
    var name = uri.lastPathSegment ?: "file"
    var size = -1L
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
      if (c.moveToFirst()) {
        c.getString(0)?.let { name = it }
        if (!c.isNull(1)) size = c.getLong(1)
      }
    }
    val mime = resolver.getType(uri) ?: "application/octet-stream"
    val looksText = mime.startsWith("text/") || mime == "application/json" || mime == "application/xml" ||
      Regex("\\.(usfm|sfm|txt|vtt|srt|csv|tsv|json|md|xml|xliff|xlf|po|idml)$", RegexOption.IGNORE_CASE).containsMatchIn(name)
    var text = ""
    if (looksText && size in 0..maxTextBytes) {
      text = resolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
    } else if (looksText && size < 0) {
      val bytes = resolver.openInputStream(uri)?.use { it.readNBytesCompat(maxTextBytes + 1) } ?: ByteArray(0)
      if (bytes.size <= maxTextBytes) text = bytes.toString(Charsets.UTF_8)
      size = bytes.size.toLong()
    }
    return PickedFile(name, size.toDouble(), mime, text, uri.toString())
  }

  private fun java.io.InputStream.readNBytesCompat(limit: Long): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    var total = 0L
    while (total < limit) {
      val n = read(buffer, 0, minOf(buffer.size.toLong(), limit - total).toInt())
      if (n < 0) break
      out.write(buffer, 0, n)
      total += n
    }
    return out.toByteArray()
  }

  // Finding 13: what the app keeps on the phone is sealed with a Keystore-wrapped key (Sealer.kt)
  // Data saver (Sam, Dec 14): the app follows the phone's own Data Saver. Android holds the app back when Data Saver
  // is on and the app isn't on the "Unrestricted data" list (RESTRICT_BACKGROUND_STATUS_ENABLED).
  private fun connectivity(): ConnectivityManager =
    AndroidHost.context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

  private fun restrictWord(cm: ConnectivityManager): String = when (cm.restrictBackgroundStatus) {
    ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED -> "enabled"
    ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED -> "whitelisted"
    else -> "disabled"
  }

  override fun phoneDataState(): PhoneDataState {
    val cm = connectivity()
    return PhoneDataState(cm.isActiveNetworkMetered, restrictWord(cm))
  }

  private var dataChange: Callback<(PhoneDataState) -> Unit>? = null
  private var isWatchingData = false

  override fun watchPhoneData(onChange: Callback<(PhoneDataState) -> Unit>) {
    dataChange = onChange
    if (isWatchingData) return
    isWatchingData = true
    val context = AndroidHost.context.applicationContext
    val cm = connectivity()
    val main = Handler(Looper.getMainLooper())
    // metered comes from the new network's own capabilities when they are given (isActiveNetworkMetered can lag)
    val send = { metered: Boolean? ->
      main.post { dataChange?.callAndForget(PhoneDataState(metered ?: cm.isActiveNetworkMetered, restrictWord(cm))) }
      Unit
    }
    // The broadcast comes before Android has updated this app's status (it read one change behind), so it is read
    // again a moment later; the JS side drops repeats
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context, intent: Intent) {
        send(null)
        main.postDelayed({ send(null) }, 500)
        main.postDelayed({ send(null) }, 2000)
      }
    }
    val filter = IntentFilter(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED)
    // A system broadcast: it still arrives with RECEIVER_NOT_EXPORTED
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    else context.registerReceiver(receiver, filter)
    cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) { send(null) }
      override fun onLost(network: Network) { send(null) }
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        val free = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
          (Build.VERSION.SDK_INT >= 30 && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED))
        send(!free)
      }
    })
  }

  // The phone's "Mobile data usage" page for this app (where Unrestricted data is), else the app's details page
  override fun openDataSettings(): Boolean {
    val activity = AndroidHost.activity
    val app = Uri.parse("package:${activity.packageName}")
    for (action in listOf(Settings.ACTION_IGNORE_BACKGROUND_DATA_RESTRICTIONS_SETTINGS, Settings.ACTION_APPLICATION_DETAILS_SETTINGS)) {
      try {
        activity.startActivity(Intent(action, app))
        return true
      } catch (_: ActivityNotFoundException) {
      }
    }
    return false
  }

  override fun appVersion(): AppVersion {
    val context = AndroidHost.context
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    return AppVersion(code.toDouble(), info.versionName ?: "")
  }

  private var foreground: Callback<() -> Unit>? = null
  private var isWatchingForeground = false

  override fun watchForeground(onForeground: Callback<() -> Unit>) {
    foreground = onForeground
    if (isWatchingForeground) return
    isWatchingForeground = true
    val app = AndroidHost.context.applicationContext as Application
    app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
      override fun onActivityStarted(activity: Activity) { foreground?.callAndForget() }
      override fun onActivityCreated(activity: Activity, state: Bundle?) {}
      override fun onActivityResumed(activity: Activity) {}
      override fun onActivityPaused(activity: Activity) {}
      override fun onActivityStopped(activity: Activity) {}
      override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
      override fun onActivityDestroyed(activity: Activity) {}
    })
  }

  private var appState: Callback<(Boolean) -> Unit>? = null
  private var isWatchingAppState = false
  private var startedActivities = 0

  // The Live socket closes in the background and opens again at the front (data/live.ts). Counted, so moving between
  // two of the app's own Activities never reads as "background"
  override fun watchAppState(onChange: Callback<(Boolean) -> Unit>) {
    appState = onChange
    if (isWatchingAppState) return
    isWatchingAppState = true
    val app = AndroidHost.context.applicationContext as Application
    app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
      override fun onActivityStarted(activity: Activity) {
        startedActivities++
        if (startedActivities == 1) appState?.callAndForget(true)
      }
      override fun onActivityStopped(activity: Activity) {
        startedActivities = maxOf(0, startedActivities - 1)
        if (startedActivities == 0) appState?.callAndForget(false)
      }
      override fun onActivityCreated(activity: Activity, state: Bundle?) {}
      override fun onActivityResumed(activity: Activity) {}
      override fun onActivityPaused(activity: Activity) {}
      override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
      override fun onActivityDestroyed(activity: Activity) {}
    })
  }

  // ---- Self-update, TEST BUILDS ONLY (Sam, Dec 14). Google Play restricts REQUEST_INSTALL_PACKAGES, so the committed
  // manifest never asks for it; the test-build patch adds it. Without it every call here refuses, and the app's
  // Update rows stay hidden.
  //
  // PLAY STORE BUILD: this is where Google's In-App Updates API would go instead (com.google.android.play:app-update,
  // AppUpdateManagerFactory.create(context).appUpdateInfo, then startUpdateFlowForResult with an IMMEDIATE or
  // FLEXIBLE AppUpdateOptions). Not added yet: no Play Core dependency until there is a Play Store build.

  override fun canSelfUpdate(): Boolean {
    val context = AndroidHost.context
    val asked = runCatching {
      context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions
    }.getOrNull() ?: return false
    return asked.contains("android.permission.REQUEST_INSTALL_PACKAGES")
  }

  @Volatile private var downloaded = 0L
  @Volatile private var downloadSize = -1L
  @Volatile private var isDownloading = false

  override fun updateProgress(): Double =
    if (downloadSize <= 0) -1.0 else (downloaded.toDouble() / downloadSize).coerceIn(0.0, 1.0)

  override fun downloadUpdate(url: String, fileName: String): Promise<String> {
    val promise = Promise<String>()
    if (!canSelfUpdate()) {
      promise.reject(Error("This build can't update itself."))
      return promise
    }
    if (isDownloading) {
      promise.reject(Error("A download is already running."))
      return promise
    }
    isDownloading = true
    downloaded = 0
    downloadSize = -1
    val directory = File(AndroidHost.context.cacheDir, "updates").apply { mkdirs() }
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
          if (connection.responseCode !in 200..299) throw Error("The test page answered ${connection.responseCode}.")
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
        promise.reject(e)
      } finally {
        isDownloading = false
      }
    }.start()
    return promise
  }

  override fun installUpdate(path: String): String {
    if (!canSelfUpdate()) return "unavailable"
    val activity = AndroidHost.activity
    val pkg = Uri.parse("package:${activity.packageName}")
    // The first time, Android needs "Allow from this source" for this app; the person comes back and taps Install again
    if (!activity.packageManager.canRequestPackageInstalls()) {
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, pkg))
      return "needs-permission"
    }
    val file = File(path)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.phonenative.files", file)
    val install = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.startActivity(install)
    return "installing"
  }

  override fun canSeal(): Boolean = Sealer.key() != null

  override fun sealText(text: String): String = Sealer.seal(text)

  override fun openText(sealed: String): String = Sealer.open(sealed)

  private fun openChooser(send: Intent, title: String?) {
    val activity = AndroidHost.activity
    val chooser = Intent.createChooser(send, title)
    activity.startActivity(chooser)
  }

  private fun rgbaToArgb(rgba: Double): Int {
    val value = rgba.toLong()
    return ((value ushr 8) or ((value and 255) shl 24)).toInt()
  }

  companion object : HybridPhoneNativeSpec.Companion {
    override fun constructor() = HybridPhoneNative()
  }
}
