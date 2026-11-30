import ExpoModulesCore
import Foundation

/**
 Uploads iOS makes for the app, in one background session with a fixed name.

 `expo-file-system`'s upload task already used a background session, but it
 named that session afresh on every launch. A transfer iOS finished after it
 had closed the app was then delivered to a session nobody would ever open
 again, and its answer was lost; and the app's queue, written in JavaScript,
 handed iOS one or two recordings at a time and only while it was open, so
 locking the phone stopped everything behind them.

 Here the session's name never changes, so a relaunch reattaches to whatever
 iOS is still sending or has finished. Every upload is a file on disk, which is
 the only kind a background session keeps going once the app is suspended, and
 its outcome is written to `records.json` before JavaScript hears of it, so the
 next launch can read it even if the app was closed in between.

 What iOS does not allow, and nothing here can change: an upload stops when the
 technician swipes the app away in the app switcher. Apple cancels a force-quit
 app's background transfers and does not relaunch it; the queue carries on from
 Cloudflare's offset the next time the app is opened.
 */
final class BackgroundUploadCenter: NSObject, URLSessionDataDelegate {
  static let shared = BackgroundUploadCenter()
  static let sessionIdentifier = "com.texasrenters.inspection.background-upload"

  /// Enough for any answer the app reads (a photo id, an error message).
  private static let maxResponseBytes = 64 * 1024
  /// A finished upload nobody collected is dropped after this long.
  private static let keepFinishedSeconds: Double = 3 * 24 * 60 * 60
  /// How long after a launch an upload iOS no longer knows of counts as lost.
  private static let lostAfterSeconds: Double = 10

  private let lock = NSRecursiveLock()
  /// Events for JavaScript, while a module is listening, and which module set it.
  private var onEvent: ((String, [String: Any]) -> Void)?
  private var onEventOwner: ObjectIdentifier?
  private var records: [String: UploadRecord] = [:]
  private var responses: [Int: Data] = [:]
  private var lastProgressAt: [String: Double] = [:]
  private var loaded = false
  private var activatedAt: Double?
  private var session: URLSession?
  private var systemCompletionHandler: (() -> Void)?
  /// iOS said this session's events were all delivered before it handed over its handler.
  private var eventsFinishedWithoutHandler = false

  /// Listens on behalf of one module; a newer module's listener replaces it.
  func listen(owner: AnyObject, _ listener: @escaping (String, [String: Any]) -> Void) {
    lock.lock()
    onEvent = listener
    onEventOwner = ObjectIdentifier(owner)
    lock.unlock()
  }

  /// Stops listening, unless a newer module has taken over since (a reload).
  func stopListening(owner: AnyObject) {
    lock.lock()
    if onEventOwner == ObjectIdentifier(owner) {
      onEvent = nil
      onEventOwner = nil
    }
    lock.unlock()
  }

  // MARK: - Starting and reading

  /// Reattaches to the transfers iOS kept, and marks the ones it no longer has.
  func activate() {
    lock.lock()
    loadLocked()
    pruneLocked()
    let session = sessionLocked()
    let first = activatedAt == nil
    let now = Date().timeIntervalSince1970
    if first { activatedAt = now }
    lock.unlock()
    guard first else { return }
    // Later than the relaunch itself: iOS delivers what finished while the app
    // was closed through the delegate first, and those are not lost. Only
    // uploads from before this launch are judged -- one started since is
    // going, whether or not the list iOS returns has caught up with it.
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Self.lostAfterSeconds) { [weak self] in
      session.getAllTasks { tasks in self?.markLost(keeping: tasks, startedBefore: now) }
    }
  }

  /**
   Hands one upload to iOS, or answers the one already known by that id.

   The lock is held throughout, form body included: a second call for the same
   id must find this one's record, not start another beside it.

   The second half is the point: JavaScript asks again for an upload it may
   already have handed over, before a restart it does not remember, and must
   attach to that transfer rather than start a second one beside it.
   */
  func start(_ request: UploadRequest) throws -> UploadRecord {
    lock.lock()
    defer { lock.unlock() }
    loadLocked()
    if let existing = records[request.id] { return existing }
    guard FileManager.default.fileExists(atPath: request.file.path) else {
      throw uploadError("The file to upload is no longer on this device.")
    }

    var urlRequest = URLRequest(url: request.url)
    urlRequest.httpMethod = request.method
    for (name, value) in request.headers { urlRequest.setValue(value, forHTTPHeaderField: name) }

    var source = request.file
    var bodyFile: String?
    if let multipart = request.multipart {
      let boundary = "TexasRenters-\(UUID().uuidString)"
      source = try Self.writeMultipartBody(from: request.file, multipart: multipart, boundary: boundary)
      bodyFile = source.path
      urlRequest.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    }

    let task = sessionLocked().uploadTask(with: urlRequest, fromFile: source)
    task.taskDescription = request.id
    let record = UploadRecord(
      id: request.id,
      taskIdentifier: task.taskIdentifier,
      state: "running",
      bytesSent: 0,
      bytesTotal: 0,
      status: nil,
      headers: nil,
      body: nil,
      error: nil,
      bodyFile: bodyFile,
      startedAt: Date().timeIntervalSince1970,
      finishedAt: nil
    )
    records[request.id] = record
    saveLocked()
    task.resume()
    return record
  }

  func record(_ id: String) -> UploadRecord? {
    lock.lock()
    defer { lock.unlock() }
    loadLocked()
    return records[id]
  }

  func all() -> [UploadRecord] {
    lock.lock()
    defer { lock.unlock() }
    loadLocked()
    return Array(records.values)
  }

  /// Drops an upload's record, stopping it first if iOS is still sending it.
  func forget(_ id: String) {
    lock.lock()
    loadLocked()
    guard var record = records.removeValue(forKey: id) else {
      lock.unlock()
      return
    }
    let running = record.state == "running" ? record.taskIdentifier : nil
    removeBodyFile(&record)
    lastProgressAt.removeValue(forKey: id)
    saveLocked()
    let session = sessionLocked()
    lock.unlock()
    guard let running else { return }
    session.getAllTasks { tasks in
      tasks.first { $0.taskIdentifier == running }?.cancel()
    }
  }

  /// iOS launched or woke the app to deliver this session's events.
  func handleEvents(completionHandler: @escaping () -> Void) {
    lock.lock()
    let alreadyFinished = eventsFinishedWithoutHandler
    eventsFinishedWithoutHandler = false
    if !alreadyFinished { systemCompletionHandler = completionHandler }
    lock.unlock()
    activate()
    // The session was opened at launch, before iOS handed this over, and may
    // have delivered everything already: answer at once rather than never.
    if alreadyFinished { Self.answer(completionHandler) }
  }

  // MARK: - URLSession delegate

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didSendBodyData bytesSent: Int64,
    totalBytesSent: Int64,
    totalBytesExpectedToSend: Int64
  ) {
    guard let id = task.taskDescription else { return }
    lock.lock()
    guard var record = records[id], record.taskIdentifier == task.taskIdentifier else {
      lock.unlock()
      return
    }
    record.bytesSent = totalBytesSent
    record.bytesTotal = max(totalBytesExpectedToSend, 0)
    records[id] = record
    // Once a second is plenty for a progress bar, and far cheaper than every
    // packet across the bridge.
    let now = Date().timeIntervalSince1970
    let due = now - (lastProgressAt[id] ?? 0) >= 1
    if due { lastProgressAt[id] = now }
    lock.unlock()
    if due {
      emit("onUploadProgress", [
        "id": id,
        "bytesSent": Double(record.bytesSent),
        "bytesTotal": Double(record.bytesTotal),
      ])
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.lock()
    defer { lock.unlock() }
    var body = responses[dataTask.taskIdentifier] ?? Data()
    if body.count < Self.maxResponseBytes { body.append(data.prefix(Self.maxResponseBytes - body.count)) }
    responses[dataTask.taskIdentifier] = body
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let data = responses.removeValue(forKey: task.taskIdentifier)
    guard let id = task.taskDescription, var record = records[id], record.taskIdentifier == task.taskIdentifier
    else {
      lock.unlock()
      return
    }
    let response = task.response as? HTTPURLResponse
    record.state = "finished"
    record.status = response?.statusCode
    record.headers = response.map(Self.headers(of:))
    record.body = data.flatMap { String(data: $0, encoding: .utf8) }
    record.error = response == nil ? (error?.localizedDescription ?? "The upload did not finish.") : nil
    record.finishedAt = Date().timeIntervalSince1970
    removeBodyFile(&record)
    records[id] = record
    lastProgressAt.removeValue(forKey: id)
    saveLocked()
    lock.unlock()
    emit("onUploadFinished", record.dictionary)
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    lock.lock()
    let handler = systemCompletionHandler
    systemCompletionHandler = nil
    if handler == nil { eventsFinishedWithoutHandler = true }
    lock.unlock()
    if let handler { Self.answer(handler) }
  }

  /// Tells iOS the app is done with this session's events, on the main thread as it expects.
  private static func answer(_ handler: @escaping () -> Void) {
    DispatchQueue.main.async {
      handler()
      BackgroundUploadAppDelegate.releaseOtherHolders(of: sessionIdentifier)
    }
  }

  // MARK: - Internals

  private func emit(_ name: String, _ body: [String: Any]) {
    lock.lock()
    let listener = onEvent
    lock.unlock()
    listener?(name, body)
  }

  private func sessionLocked() -> URLSession {
    if let session { return session }
    let configuration = URLSessionConfiguration.background(withIdentifier: Self.sessionIdentifier)
    // Started while the app is on screen, so iOS sends now rather than when it
    // sees fit (Wi-Fi, a charger).
    configuration.isDiscretionary = false
    configuration.sessionSendsLaunchEvents = true
    // Two at a time per host, like the queue before it: the rest wait in iOS's
    // own queue and start as those finish, with the app closed or not.
    configuration.httpMaximumConnectionsPerHost = 2
    // An upload that has not got through in six hours is given up, so the app
    // can ask for a new link rather than wait on a dead one.
    configuration.timeoutIntervalForResource = 6 * 60 * 60
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    let created = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    session = created
    return created
  }

  private func markLost(keeping tasks: [URLSessionTask], startedBefore cutoff: Double) {
    let live = Set(tasks.map { $0.taskIdentifier })
    var lost: [UploadRecord] = []
    lock.lock()
    for (id, record) in records
    where record.state == "running" && record.startedAt < cutoff && !live.contains(record.taskIdentifier) {
      var finished = record
      finished.state = "finished"
      finished.error = "The upload stopped when the app was closed."
      finished.finishedAt = Date().timeIntervalSince1970
      removeBodyFile(&finished)
      records[id] = finished
      lost.append(finished)
    }
    if !lost.isEmpty { saveLocked() }
    lock.unlock()
    lost.forEach { emit("onUploadFinished", $0.dictionary) }
  }

  private func pruneLocked() {
    let cutoff = Date().timeIntervalSince1970 - Self.keepFinishedSeconds
    let stale = records.values.filter { $0.state == "finished" && ($0.finishedAt ?? 0) < cutoff }
    guard !stale.isEmpty else { return }
    for var record in stale {
      removeBodyFile(&record)
      records.removeValue(forKey: record.id)
    }
    saveLocked()
  }

  private func removeBodyFile(_ record: inout UploadRecord) {
    guard let path = record.bodyFile else { return }
    try? FileManager.default.removeItem(atPath: path)
    record.bodyFile = nil
  }

  /**
   Reads `records.json` once, and only counts it read when it was.

   A file that exists but cannot be read -- a phone restarted and not yet
   unlocked -- is tried again next time. Counting it read would let the next
   save write over every upload it holds.
   */
  private func loadLocked() {
    guard !loaded, let url = try? Self.recordsFile() else { return }
    guard FileManager.default.fileExists(atPath: url.path) else {
      loaded = true
      return
    }
    guard let data = try? Data(contentsOf: url) else { return }
    loaded = true
    // Unreadable as records: start afresh rather than never saving again.
    guard let stored = try? JSONDecoder().decode([UploadRecord].self, from: data) else { return }
    for record in stored where records[record.id] == nil { records[record.id] = record }
  }

  private func saveLocked() {
    guard loaded, let url = try? Self.recordsFile(),
          let data = try? JSONEncoder().encode(Array(records.values))
    else { return }
    try? data.write(to: url, options: .atomic)
  }

  private static func headers(of response: HTTPURLResponse) -> [String: String] {
    var out: [String: String] = [:]
    for (key, value) in response.allHeaderFields { out["\(key)"] = "\(value)" }
    return out
  }

  /// This module's folder, kept out of iCloud backups: nothing in it outlives the upload it serves.
  private static func directory(_ name: String? = nil) throws -> URL {
    var base = try FileManager.default
      .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("BackgroundUpload", isDirectory: true)
    try createExcludedFromBackup(&base)
    guard let name else { return base }
    var url = base.appendingPathComponent(name, isDirectory: true)
    try createExcludedFromBackup(&url)
    return url
  }

  private static func createExcludedFromBackup(_ url: inout URL) throws {
    guard !FileManager.default.fileExists(atPath: url.path) else { return }
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? url.setResourceValues(values)
  }

  private static func recordsFile() throws -> URL {
    try directory().appendingPathComponent("records.json")
  }

  /**
   The request body of a form upload, written out as a file.

   A background session sends only from a file, so the form fields and the
   photograph go into one beside it, deleted once the upload has finished.
   */
  private static func writeMultipartBody(
    from file: URL,
    multipart: UploadRequest.Multipart,
    boundary: String
  ) throws -> URL {
    let target = try directory("bodies").appendingPathComponent("\(UUID().uuidString).body")
    guard FileManager.default.createFile(atPath: target.path, contents: nil) else {
      throw uploadError("Could not prepare the upload.")
    }
    do {
      let output = try FileHandle(forWritingTo: target)
      defer { try? output.close() }
      var head = ""
      for (name, value) in multipart.parameters.sorted(by: { $0.key < $1.key }) {
        head += "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(quoted(name))\"\r\n\r\n\(value)\r\n"
      }
      head += "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(quoted(multipart.fieldName))\"; "
        + "filename=\"\(quoted(multipart.fileName))\"\r\nContent-Type: \(multipart.mimeType)\r\n\r\n"
      try output.write(contentsOf: Data(head.utf8))
      let input = try FileHandle(forReadingFrom: file)
      defer { try? input.close() }
      while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty {
        try output.write(contentsOf: chunk)
      }
      try output.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
      return target
    } catch {
      try? FileManager.default.removeItem(at: target)
      throw error
    }
  }

  private static func quoted(_ text: String) -> String {
    text
      .replacingOccurrences(of: "\"", with: "%22")
      .replacingOccurrences(of: "\r", with: " ")
      .replacingOccurrences(of: "\n", with: " ")
  }
}

/// One upload as JavaScript sees it, and as `records.json` keeps it.
struct UploadRecord: Codable {
  var id: String
  var taskIdentifier: Int
  /// "running" or "finished".
  var state: String
  var bytesSent: Int64
  var bytesTotal: Int64
  /// The HTTP status, when there was an answer.
  var status: Int?
  var headers: [String: String]?
  var body: String?
  /// Why there was no answer.
  var error: String?
  /// A form body this module wrote, removed once the upload is over.
  var bodyFile: String?
  var startedAt: Double
  var finishedAt: Double?

  var dictionary: [String: Any] {
    var out: [String: Any] = [
      "id": id,
      "state": state,
      "bytesSent": Double(bytesSent),
      "bytesTotal": Double(bytesTotal),
      "startedAt": startedAt * 1000,
    ]
    if let status { out["status"] = status }
    if let headers { out["headers"] = headers }
    if let body { out["body"] = body }
    if let error { out["error"] = error }
    if let finishedAt { out["finishedAt"] = finishedAt * 1000 }
    return out
  }
}

/// What JavaScript asks for: one file, to one address.
struct UploadRequest {
  struct Multipart {
    let fieldName: String
    let mimeType: String
    let fileName: String
    let parameters: [String: String]
  }

  let id: String
  let url: URL
  let method: String
  let file: URL
  let headers: [String: String]
  let multipart: Multipart?

  init(_ raw: [String: Any]) throws {
    guard let id = raw["id"] as? String, !id.isEmpty else { throw uploadError("An upload needs an id.") }
    guard let address = raw["url"] as? String, let url = URL(string: address) else {
      throw uploadError("The upload address is not valid.")
    }
    guard let fileUri = raw["fileUri"] as? String, let file = UploadRequest.fileURL(fileUri) else {
      throw uploadError("The file to upload is not on this device.")
    }
    self.id = id
    self.url = url
    self.method = (raw["method"] as? String) ?? "POST"
    self.file = file
    self.headers = UploadRequest.strings(raw["headers"])
    if let form = raw["multipart"] as? [String: Any] {
      self.multipart = Multipart(
        fieldName: form["fieldName"] as? String ?? "file",
        mimeType: form["mimeType"] as? String ?? "application/octet-stream",
        fileName: form["fileName"] as? String ?? file.lastPathComponent,
        parameters: UploadRequest.strings(form["parameters"])
      )
    } else {
      self.multipart = nil
    }
  }

  private static func strings(_ value: Any?) -> [String: String] {
    guard let dictionary = value as? [String: Any] else { return [:] }
    var out: [String: String] = [:]
    for (key, item) in dictionary {
      if let text = item as? String {
        out[key] = text
      } else if let number = item as? NSNumber {
        out[key] = number.stringValue
      }
    }
    return out
  }

  private static func fileURL(_ uri: String) -> URL? {
    if uri.hasPrefix("file://") {
      if let url = URL(string: uri), url.isFileURL { return url }
      return URL(fileURLWithPath: String(uri.dropFirst("file://".count)))
    }
    if uri.hasPrefix("/") { return URL(fileURLWithPath: uri) }
    return nil
  }
}

func uploadError(_ message: String) -> Exception {
  Exception(name: "ERR_BACKGROUND_UPLOAD", description: message)
}
