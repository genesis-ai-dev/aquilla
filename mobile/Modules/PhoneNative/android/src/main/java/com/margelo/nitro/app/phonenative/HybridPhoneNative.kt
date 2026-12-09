package com.margelo.nitro.app.phonenative

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.os.Build
import android.text.InputType
import android.util.TypedValue
import android.widget.EditText
import androidx.core.content.FileProvider
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.AssetFonts
import com.margelo.nitro.renderer.HybridTextInputSpec
import com.margelo.nitro.renderer.NativeView
import java.io.File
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
