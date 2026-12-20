import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import RnBenchSupport
import UIKit

// RnBenchFactoryDelegate (local pod RnBenchSupport) installs global.__xtrOut. global.__xtr is installed by the
// Xtr pod from packages/xtrjs (autolinking, react-native.config.js), which compiles the .xtr.ts files in its build phase,
// with no code in the app.
class SceneDelegate: RnBenchFactoryDelegate, UIWindowSceneDelegate {
  var window: UIWindow?
  var reactNativeFactory: RCTReactNativeFactory?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else {
      return
    }

    dependencyProvider = RCTAppDependencyProvider()
    reactNativeFactory = RCTReactNativeFactory(delegate: self)
    window = UIWindow(windowScene: windowScene)
    // Long benchmark runs on a physical phone: keep the screen on (auto-lock would suspend the app).
    UIApplication.shared.isIdleTimerDisabled = true
    
    #if DEBUG
    let devMenuConfiguration = RCTDevMenuConfiguration(
      devMenuEnabled: true,
      shakeGestureEnabled: true,
      keyboardShortcutsEnabled: true
    )
    reactNativeFactory?.devMenuConfiguration = devMenuConfiguration
    #endif
    
    reactNativeFactory?.startReactNative(
      withModuleName: "RnBench",
      in: window,
      connectionOptions: connectionOptions
    )

   
  }

  // The scene's state as it changes, on stdout at once (the main thread, so also while the JS thread is busy with a
  // benchmark): a run that stops says whether iOS took the app out of the foreground, and when.
  private func state(_ what: String) {
    let line = "[XTR_BENCH] SCENE \(what) at \(String(format: "%.3f", Date().timeIntervalSince1970))\n"
    FileHandle.standardOutput.write(line.data(using: .utf8)!)
  }

  func sceneDidBecomeActive(_ scene: UIScene) { state("active") }
  func sceneWillResignActive(_ scene: UIScene) { state("will resign active") }
  func sceneDidEnterBackground(_ scene: UIScene) { state("background") }
  func sceneWillEnterForeground(_ scene: UIScene) { state("will enter foreground") }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    RCTLinkingManager.scene(scene, openURLContexts: URLContexts)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    RCTLinkingManager.scene(scene, continue: userActivity)
  }

  override func bundleURL() -> URL? {
    #if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}
