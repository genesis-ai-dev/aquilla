package com.margelo.nitro.app.audionative

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log

/**
 * Keeps the microphone on while the screen is off or the app is behind another one (finding 8). Android stops
 * giving a background app's recorder any sound; a microphone foreground service is how a recording app keeps it.
 * Started from startRecording (while the app is on screen, as Android 14 requires) and stopped with the recording.
 * The small ongoing "Recording…" notification shows only when notifications are allowed; the service runs either way.
 */
class RecordingService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      val notification = notification()
      if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      else startForeground(ID, notification)
    } catch (e: Throwable) {
      // Android refused (e.g. the app wasn't on screen): the recording still runs while the app is visible
      Log.w("AquillaRecording", "Couldn't keep the microphone on in the background", e)
      stopSelf()
    }
    return START_NOT_STICKY
  }

  // Swiping the app away ends the process; the take left behind is found by orphanRecording() on the next launch
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
  }

  private fun notification(): Notification {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Recording", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shown while Aquilla is recording"
        setShowBadge(false)
      })
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
    return builder
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle("Recording…")
      .setContentText("Aquilla is recording. Open the app to stop.")
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
      .apply { if (open != null) setContentIntent(open) }
      .apply { if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
      .build()
  }

  companion object {
    private const val ID = 4107
    private const val CHANNEL = "aquilla.recording"

    fun start(context: Context) {
      runCatching {
        val intent = Intent(context, RecordingService::class.java)
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
      }.onFailure { Log.w("AquillaRecording", "Couldn't start the recording service", it) }
    }

    fun stop(context: Context) {
      runCatching { context.stopService(Intent(context, RecordingService::class.java)) }
    }
  }
}
