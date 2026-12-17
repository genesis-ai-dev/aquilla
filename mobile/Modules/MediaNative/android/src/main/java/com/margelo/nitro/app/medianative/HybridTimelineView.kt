package com.margelo.nitro.app.medianative

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridTimelineView private constructor(
  private val canvas: TimelineCanvas,
  override val nativeState: ViewState,
) : HybridTimelineViewSpec(), NativeView, ViewOperations by nativeState {
  init {
    nativeState.bind(this)
    canvas.events = object : TimelineCanvas.Events {
      override fun touch() { onTouch?.callAndForget() }
      override fun scrub(t: Double, done: Boolean) { onScrub?.callAndForget(t, done) }
      override fun tap(kind: String, id: String) { onTap?.callAndForget(kind, id) }
      override fun edit(id: String, kind: String, value: Double, done: Boolean) { onEdit?.callAndForget(id, kind, value, done) }
      override fun zoom(pps: Double) { onZoom?.callAndForget(pps) }
    }
  }

  override var selectedId: String = ""
    set(value) {
      field = value
      canvas.select(value)
    }
  override var onTouch: Callback<() -> Unit>? = null
  override var onScrub: Callback<(positionSec: Double, done: Boolean) -> Unit>? = null
  override var onTap: Callback<(kind: String, id: String) -> Unit>? = null
  override var onEdit: Callback<(id: String, kind: String, valueSec: Double, done: Boolean) -> Unit>? = null
  override var onZoom: Callback<(pointsPerSecond: Double) -> Unit>? = null

  override fun setModel(json: String) = canvas.setModel(json)
  override fun sync(positionSec: Double, playing: Boolean, rate: Double) = canvas.sync(positionSec, playing, rate)
  override fun setZoom(pointsPerSecond: Double) = canvas.setZoom(pointsPerSecond)

  companion object : HybridTimelineViewSpec.Companion {
    override fun constructor(): HybridTimelineView {
      val c = TimelineCanvas(AndroidHost.context)
      return HybridTimelineView(c, ViewState(c))
    }
  }
}
