package com.frontierrnd.aquilla

import android.content.res.ColorStateList
import android.content.res.Configuration
import android.view.View
import android.view.Window
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentManager
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitroui.runtime.NitroActivity

class MainActivity : NitroActivity() {
  // Light/dark is handled here instead of by recreating the Activity (android:configChanges="uiMode" in the
  // manifest). NitroUI 0.3.0 holds a recreated Activity's first draw until no view has a layout pending, and with
  // the editor's keyboard up one text label never settles, so the new window stayed black until a restart.
  // Without recreation the screens, keyboard and open sheets stay put. Re-attaching the same Activity is how NitroUI
  // tells Appearance (useColorScheme), screen backgrounds and labels that the scheme changed; the system bar icons
  // and any open sheet's own surface are set again here, because those were only set when they were created.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val dark = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    enableEdgeToEdge()
    // enableEdgeToEdge reads light/dark from the window's resources, which can still be the old ones here, so the
    // bar icons are set from the new configuration as well, now and once the switch has settled
    setBarIcons(window, dark)
    window.decorView.post { setBarIcons(window, dark) }
    val reload = AndroidHost.reload ?: return
    AndroidHost.attach(this, reload)
    val attributes = theme.obtainStyledAttributes(intArrayOf(android.R.attr.colorBackground))
    val page = attributes.getColor(0, 0)
    attributes.recycle()
    // Material's sheet view; the app module doesn't compile against Material, so it's found by name
    val sheetId = resources.getIdentifier("design_bottom_sheet", "id", packageName)
    restyleSheets(supportFragmentManager, sheetId, page, dark)
  }

  private fun setBarIcons(window: Window, dark: Boolean) {
    val bars = WindowCompat.getInsetsController(window, window.decorView)
    bars.isAppearanceLightStatusBars = !dark
    bars.isAppearanceLightNavigationBars = !dark
  }

  private fun restyleSheets(manager: FragmentManager, sheetId: Int, page: Int, dark: Boolean) {
    for (fragment in manager.fragments) {
      if (fragment is DialogFragment) {
        val dialog = fragment.dialog
        val sheet = if (sheetId == 0) null else dialog?.findViewById<View>(sheetId)
        sheet?.backgroundTintList = ColorStateList.valueOf(page)
        dialog?.window?.let { setBarIcons(it, dark) }
      }
      if (fragment.isAdded) restyleSheets(fragment.childFragmentManager, sheetId, page, dark)
    }
  }
}
