import ExpoModulesCore
import Foundation

/**
 Reconnects the upload session as the app starts, and answers iOS when it
 wakes the app to deliver that session's events.

 Early on purpose: when iOS relaunches a closed app because an upload finished,
 it expects the session with the same name to be opened again during launch,
 before JavaScript has loaded.
 */
public class BackgroundUploadAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    BackgroundUploadCenter.shared.activate()
    return true
  }

  public func application(
    _ application: UIApplication,
    handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    // Another module's session: not ours to hold up.
    guard identifier == BackgroundUploadCenter.sessionIdentifier else {
      completionHandler()
      return
    }
    BackgroundUploadCenter.shared.handleEvents(completionHandler: completionHandler)
  }

  /**
   Releases the copies of iOS's completion handler that other modules keep for
   this session.

   Expo hands the one handler to every app delegate subscriber and calls iOS's
   only once all of them have called it. `expo-file-system` stores its copy by
   session name and calls it only when its own session finishes, which this
   one never is -- so without this, iOS would never hear that the app was done
   with this session's events. Asked by selector, so nothing here links
   against `expo-file-system`.
   */
  static func releaseOtherHolders(of identifier: String) {
    let selector = NSSelectorFromString("invokeCompletionHandlerForSessionIdentifier:")
    var holders: [NSObject] = ExpoAppDelegateSubscriberRepository.subscribers.compactMap { $0 as? NSObject }
    holders.append(contentsOf: legacySingletons())
    for holder in holders where !(holder is BackgroundUploadAppDelegate) && holder.responds(to: selector) {
      holder.perform(selector, with: identifier)
    }
  }

  /// Expo's older singleton modules, which receive the same events through a wrapper.
  private static func legacySingletons() -> [NSObject] {
    ModuleRegistryProvider.singletonModules().compactMap { $0 as? NSObject }
  }
}
