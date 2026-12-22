package expo.modules.aquillaaudio

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/** The app's one clock, as the timeline and the film follow it: where it is and whether it moves on by itself. */
class Clock : Record {
  @Field val position: Double = 0.0
  @Field val playing: Boolean = false
  @Field val rate: Double = 1.0
}

/** An ExpoView holding one Android view that fills it (React Native sizes the box; the child is laid out here). */
@SuppressLint("ViewConstructor")
abstract class Holder(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  protected fun hold(child: View) {
    addView(child, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    val w = r - l
    val h = b - t
    for (i in 0 until childCount) {
      val c = getChildAt(i)
      c.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
      c.layout(0, 0, w, h)
    }
  }
}

@SuppressLint("ViewConstructor")
class WaveformView(context: Context, appContext: AppContext) : Holder(context, appContext) {
  internal val wave = WaveCanvas(context)
  init { hold(wave) }
}

@SuppressLint("ViewConstructor")
class TimelineView(context: Context, appContext: AppContext) : Holder(context, appContext) {
  internal val canvas = TimelineCanvas(context)
  private val onTouch by EventDispatcher<Map<String, Any>>()
  private val onScrub by EventDispatcher<Map<String, Any>>()
  private val onTap by EventDispatcher<Map<String, Any>>()
  private val onEdit by EventDispatcher<Map<String, Any>>()
  private val onZoom by EventDispatcher<Map<String, Any>>()
  private var model = ""

  init {
    hold(canvas)
    canvas.events = object : TimelineCanvas.Events {
      override fun touch() = onTouch(emptyMap())
      override fun scrub(t: Double, done: Boolean) = onScrub(mapOf("position" to t, "done" to done))
      override fun tap(kind: String, id: String) = onTap(mapOf("kind" to kind, "id" to id))
      override fun edit(id: String, kind: String, value: Double, done: Boolean) = onEdit(mapOf("id" to id, "kind" to kind, "value" to value, "done" to done))
      override fun zoom(pps: Double) = onZoom(mapOf("pointsPerSecond" to pps))
    }
  }

  /** Set only when the content changes (the same JSON again does nothing). */
  fun setModel(json: String) {
    if (json == model || json.isEmpty()) return
    model = json
    canvas.setModel(json)
  }
}

@SuppressLint("ViewConstructor")
class FilmView(context: Context, appContext: AppContext) : Holder(context, appContext) {
  internal val box = FilmBox(context)
  private val onReady by EventDispatcher<Map<String, Any>>()

  init {
    hold(box)
    box.onReady = { d -> onReady(mapOf("durationSec" to d)) }
  }
}
