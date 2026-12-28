internal import CoreGraphics
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

/// iOS stub: the timeline is drawn natively on Android first (Dec 7: Android first, iOS later). It draws nothing
/// yet, so the iOS app keeps compiling.
final class HybridTimelineView: HybridTimelineViewSpec {
  typealias AllowedChildrenType = any View

  let view = UIView(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var selectedId: String = ""
  var onTouch: (any Callback<(), Void>)?
  var onScrub: (any Callback<(Double, Bool), Void>)?
  var onTap: (any Callback<(String, String), Void>)?
  var onEdit: (any Callback<(String, String, Double, Bool), Void>)?
  var onZoom: (any Callback<(Double), Void>)?

  func setModel(json: String) throws {}
  func sync(positionSec: Double, playing: Bool, rate: Double) throws {}
  func setZoom(pointsPerSecond: Double) throws {}
}
