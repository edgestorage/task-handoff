import AVFoundation
import ExpoModulesCore
import UIKit

public final class TaskHandoffRemoteDesktopView: ExpoView {
  let displayLayer = AVSampleBufferDisplayLayer()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .clear
    if #available(iOS 17.4, *) {
      displayLayer.opacity = 0
      NotificationCenter.default.addObserver(
        self, selector: #selector(displayReadinessChanged(_:)),
        name: .AVSampleBufferDisplayLayerReadyForDisplayDidChange, object: displayLayer
      )
    }
    displayLayer.videoGravity = .resizeAspect
    layer.addSublayer(displayLayer)
    RemoteDesktopDecoderEngine.shared.attach(displayLayer)
  }

  @available(iOS 17.4, *)
  @objc private func displayReadinessChanged(_ notification: Notification) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.displayLayer.isReadyForDisplay else { return }
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      self.displayLayer.opacity = 1
      CATransaction.commit()
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    displayLayer.frame = bounds
    CATransaction.commit()
  }

  deinit {
    RemoteDesktopDecoderEngine.shared.detach(displayLayer)
  }
}
