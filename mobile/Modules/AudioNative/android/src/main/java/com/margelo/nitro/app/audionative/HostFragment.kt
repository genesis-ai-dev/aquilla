package com.margelo.nitro.app.audionative

import android.Manifest
import android.net.Uri
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity

/**
 * A view-less fragment that asks the system for one thing (the microphone, or an audio file) and removes itself
 * once it has the answer. The Activity is NitroUI's, so this is how a module gets a result without touching it.
 */
internal class HostFragment : Fragment() {
  enum class Job { Microphone, AudioFile, AudioFiles }

  var job: Job = Job.Microphone
  var onMicrophone: ((Boolean) -> Unit)? = null
  var onFile: ((Uri?) -> Unit)? = null
  var onFiles: ((List<Uri>) -> Unit)? = null
  private var launched = false

  private val askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    onMicrophone?.invoke(granted)
    done()
  }
  private val pickFile = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
    onFile?.invoke(uri)
    done()
  }

  private val pickFiles = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
    onFiles?.invoke(uris ?: emptyList())
    done()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Recreated by the system after the app was killed: nobody is waiting for the answer any more
    if (savedInstanceState != null) done()
  }

  override fun onStart() {
    super.onStart()
    if (launched) return
    launched = true
    when (job) {
      Job.Microphone -> askMic.launch(Manifest.permission.RECORD_AUDIO)
      Job.AudioFile -> pickFile.launch("audio/*")
      Job.AudioFiles -> pickFiles.launch("audio/*")
    }
  }

  private fun done() {
    if (isAdded) parentFragmentManager.beginTransaction().remove(this).commitAllowingStateLoss()
  }

  companion object {
    fun run(activity: FragmentActivity, setup: (HostFragment) -> Unit) {
      val fragment = HostFragment()
      setup(fragment)
      activity.supportFragmentManager.beginTransaction().add(fragment, "aquilla-audio-${System.nanoTime()}").commitAllowingStateLoss()
    }
  }
}
