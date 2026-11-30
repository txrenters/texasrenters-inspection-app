package expo.modules.backgroundupload

import android.content.Context
import android.net.Uri
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.workDataOf
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * The uploads Android carries on with once the app is closed.
 *
 * JavaScript loads it with `requireOptionalNativeModule`, so an update reaching
 * a binary built before this module keeps the uploader it had. See
 * `src/media/background-upload.ts`.
 */
class BackgroundUploadModule : Module() {
  /** This module's listener, so a reload's old module does not remove the new one's. */
  private val listener: (String, Map<String, Any?>) -> Unit = { name, body -> sendEvent(name, body) }

  override fun definition() = ModuleDefinition {
    Name("BackgroundUpload")

    Events("onUploadProgress", "onUploadFinished")

    OnCreate {
      UploadEvents.listener = listener
      UploadStore.prune(context)
    }

    OnDestroy {
      if (UploadEvents.listener === listener) UploadEvents.listener = null
    }

    // Hands one upload to WorkManager, or answers the one already known by its id.
    AsyncFunction("start") { request: Map<String, Any?> ->
      start(request)
    }

    AsyncFunction("get") { id: String ->
      UploadStore.record(context, id)?.let { UploadStore.toJs(it) }
    }

    AsyncFunction("list") {
      UploadStore.records(context).map { UploadStore.toJs(it) }
    }

    // Drops a record once JavaScript has what it needs from it.
    AsyncFunction("forget") { id: String ->
      WorkManager.getInstance(context).cancelUniqueWork(workName(id))
      UploadStore.forget(context, id)
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /**
   * Held under the store's lock from the check to the write, so two calls for
   * the same id cannot both find nothing and both send it.
   */
  private fun start(raw: Map<String, Any?>): Map<String, Any?> = synchronized(UploadStore) { startLocked(raw) }

  private fun startLocked(raw: Map<String, Any?>): Map<String, Any?> {
    val id = (raw["id"] as? String)?.takeIf { it.isNotEmpty() } ?: throw refused("An upload needs an id.")
    // Asked again for an upload already handed over, perhaps before a restart
    // JavaScript does not remember: attach to it rather than send it twice.
    UploadStore.record(context, id)?.let { return UploadStore.toJs(it) }

    val url = raw["url"] as? String ?: throw refused("The upload address is not valid.")
    val path = (raw["fileUri"] as? String)?.let(::filePath) ?: throw refused("The file to upload is not on this device.")
    if (!File(path).exists()) throw refused("The file to upload is no longer on this device.")

    val request = JSONObject()
      .put("id", id)
      .put("url", url)
      .put("method", raw["method"] as? String ?: "POST")
      .put("file", path)
      .put("headers", JSONObject(strings(raw["headers"])))
      .put("tusResume", raw["tusResume"] == true)
      .put("title", (raw["notificationTitle"] as? String)?.takeIf { it.isNotEmpty() } ?: UploadWorker.DEFAULT_TITLE)
    (raw["multipart"] as? Map<*, *>)?.let { form ->
      request.put(
        "multipart",
        JSONObject()
          .put("fieldName", form["fieldName"] as? String ?: "file")
          .put("mimeType", form["mimeType"] as? String ?: "application/octet-stream")
          .put("fileName", form["fileName"] as? String ?: File(path).name)
          .put("parameters", JSONObject(strings(form["parameters"]))),
      )
    }

    val record = UploadStore.begin(context, id, request)
    val work = OneTimeWorkRequestBuilder<UploadWorker>()
      .setInputData(workDataOf(UploadWorker.ID to id))
      // Waits for a connection rather than failing without one.
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      // Started at once while the app is on screen, which is also when Android
      // lets it show its notification.
      .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
      .addTag(TAG)
      .build()
    WorkManager.getInstance(context).enqueueUniqueWork(workName(id), ExistingWorkPolicy.KEEP, work)
    return UploadStore.toJs(record)
  }

  private fun refused(message: String) = CodedException("ERR_BACKGROUND_UPLOAD", message, null)

  private fun filePath(uri: String): String? = when {
    uri.startsWith("file://") -> Uri.parse(uri).path
    uri.startsWith("/") -> uri
    else -> null
  }

  private fun strings(value: Any?): Map<String, String> {
    val map = value as? Map<*, *> ?: return emptyMap()
    val out = mutableMapOf<String, String>()
    for ((key, item) in map) {
      if (key !is String || item == null) continue
      out[key] = when (item) {
        is Double -> if (item % 1.0 == 0.0) item.toLong().toString() else item.toString()
        else -> item.toString()
      }
    }
    return out
  }

  private fun workName(id: String) = "background-upload:$id"

  private companion object {
    const val TAG = "background-upload"
  }
}
