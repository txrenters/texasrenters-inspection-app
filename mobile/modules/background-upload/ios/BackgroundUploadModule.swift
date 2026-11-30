import ExpoModulesCore

/**
 The uploads iOS carries on with once the app leaves the screen.

 JavaScript loads it with `requireOptionalNativeModule`, so an update reaching
 a binary built before this module keeps the uploader it had. See
 `src/media/background-upload.ts`.
 */
public class BackgroundUploadModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BackgroundUpload")

    Events("onUploadProgress", "onUploadFinished")

    OnCreate {
      BackgroundUploadCenter.shared.listen(owner: self) { [weak self] name, body in
        self?.sendEvent(name, body.mapValues { Optional($0) })
      }
      BackgroundUploadCenter.shared.activate()
    }

    OnDestroy {
      // Only if no newer module took over: a reload creates the next one first.
      BackgroundUploadCenter.shared.stopListening(owner: self)
    }

    // Hands one upload to iOS, or answers the one already known by its id.
    AsyncFunction("start") { (request: [String: Any]) throws -> [String: Any] in
      return try BackgroundUploadCenter.shared.start(UploadRequest(request)).dictionary
    }

    AsyncFunction("get") { (id: String) -> [String: Any]? in
      return BackgroundUploadCenter.shared.record(id)?.dictionary
    }

    AsyncFunction("list") { () -> [[String: Any]] in
      return BackgroundUploadCenter.shared.all().map { $0.dictionary }
    }

    // Drops a record once JavaScript has what it needs from it.
    AsyncFunction("forget") { (id: String) in
      BackgroundUploadCenter.shared.forget(id)
    }
  }
}
