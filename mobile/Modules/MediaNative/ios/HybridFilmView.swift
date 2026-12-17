internal import CoreGraphics
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

/// iOS stub: the film is built for Android first (Dec 7: Android first, iOS later). It shows the still and plays
/// nothing, so the iOS app keeps compiling.
final class HybridFilmView: HybridFilmViewSpec {
  typealias AllowedChildrenType = any View

  let view = UIView(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var source: String = ""
  var poster: String = ""
  var loaded: Bool = false
  var muted: Bool = false
  var onReady: (any Callback<(Double), Void>)?

  func sync(positionSec: Double, playing: Bool, rate: Double) throws {}
}
