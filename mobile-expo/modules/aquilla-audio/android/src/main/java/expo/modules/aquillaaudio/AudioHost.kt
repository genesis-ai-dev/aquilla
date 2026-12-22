package expo.modules.aquillaaudio

import android.content.Context

/** The app's context for code that has no view or module at hand (the recorders); set when the module is created. */
internal object AudioHost {
  lateinit var context: Context
}
