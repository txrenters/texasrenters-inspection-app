package expo.modules.backgroundupload

import android.content.Context
import org.json.JSONObject

/**
 * Every upload handed to Android, and how each one ended, kept on disk.
 *
 * WorkManager runs an upload after the app's process is gone -- the
 * technician swiped it away, or Android reclaimed it -- and the answer has to
 * outlive that process too, so JavaScript can read it on the next launch. The
 * request is kept here rather than in the work's input data, which WorkManager
 * caps at 10 KB.
 *
 * Progress is the one thing held only in memory: it changes every second and
 * is worthless after a restart, when the upload starts over from Cloudflare's
 * offset anyway.
 */
internal object UploadStore {
  private const val PREFERENCES = "expo.modules.backgroundupload"
  private const val REQUEST = "request:"
  private const val RECORD = "record:"
  private const val KEEP_FINISHED_MS = 3L * 24 * 60 * 60 * 1000

  private val progress = mutableMapOf<String, Pair<Long, Long>>()

  private fun preferences(context: Context) =
    context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  @Synchronized
  fun request(context: Context, id: String): JSONObject? =
    preferences(context).getString(REQUEST + id, null)?.let { JSONObject(it) }

  @Synchronized
  fun record(context: Context, id: String): JSONObject? {
    val record = preferences(context).getString(RECORD + id, null)?.let { JSONObject(it) } ?: return null
    if (record.optString("state") == "running") {
      progress[id]?.let { (sent, total) ->
        record.put("bytesSent", sent)
        record.put("bytesTotal", total)
      }
    }
    return record
  }

  @Synchronized
  fun records(context: Context): List<JSONObject> =
    preferences(context).all.keys
      .filter { it.startsWith(RECORD) }
      .mapNotNull { record(context, it.removePrefix(RECORD)) }

  /** Records a new upload as running, with the request its worker will send. */
  @Synchronized
  fun begin(context: Context, id: String, request: JSONObject): JSONObject {
    val record = JSONObject()
      .put("id", id)
      .put("state", "running")
      .put("bytesSent", 0)
      .put("bytesTotal", 0)
      .put("startedAt", System.currentTimeMillis())
    preferences(context).edit()
      .putString(REQUEST + id, request.toString())
      .putString(RECORD + id, record.toString())
      .commit()
    return record
  }

  @Synchronized
  fun progress(id: String, sent: Long, total: Long) {
    progress[id] = sent to total
  }

  /** How it ended: an answer from the server, or the reason there was none. */
  @Synchronized
  fun finish(
    context: Context,
    id: String,
    status: Int?,
    headers: Map<String, String>?,
    body: String?,
    error: String?,
  ): JSONObject? {
    val record = record(context, id) ?: return null
    record.put("state", "finished")
    record.put("finishedAt", System.currentTimeMillis())
    if (status != null) record.put("status", status)
    if (headers != null) record.put("headers", JSONObject(headers))
    if (body != null) record.put("body", body)
    if (error != null) record.put("error", error)
    progress.remove(id)
    preferences(context).edit()
      .remove(REQUEST + id)
      .putString(RECORD + id, record.toString())
      .commit()
    return record
  }

  @Synchronized
  fun forget(context: Context, id: String) {
    progress.remove(id)
    preferences(context).edit().remove(REQUEST + id).remove(RECORD + id).commit()
  }

  /** Drops finished uploads nobody collected within three days. */
  @Synchronized
  fun prune(context: Context) {
    val cutoff = System.currentTimeMillis() - KEEP_FINISHED_MS
    val stale = records(context).filter {
      it.optString("state") == "finished" && it.optLong("finishedAt", 0L) < cutoff
    }
    if (stale.isEmpty()) return
    val editor = preferences(context).edit()
    for (record in stale) {
      val id = record.optString("id")
      editor.remove(REQUEST + id).remove(RECORD + id)
    }
    editor.commit()
  }

  /** A record as JavaScript reads it. */
  fun toJs(record: JSONObject): Map<String, Any?> {
    val out = mutableMapOf<String, Any?>(
      "id" to record.optString("id"),
      "state" to record.optString("state"),
      "bytesSent" to record.optDouble("bytesSent", 0.0),
      "bytesTotal" to record.optDouble("bytesTotal", 0.0),
      "startedAt" to record.optDouble("startedAt", 0.0),
    )
    if (record.has("finishedAt")) out["finishedAt"] = record.optDouble("finishedAt")
    if (record.has("status")) out["status"] = record.optInt("status")
    record.optJSONObject("headers")?.let { headers ->
      out["headers"] = headers.keys().asSequence().associateWith { headers.optString(it) }
    }
    if (record.has("body")) out["body"] = record.optString("body")
    if (record.has("error")) out["error"] = record.optString("error")
    return out
  }
}

/** Events for JavaScript, while a module is listening. */
internal object UploadEvents {
  @Volatile
  var listener: ((String, Map<String, Any?>) -> Unit)? = null

  fun emit(name: String, body: Map<String, Any?>) {
    listener?.invoke(name, body)
  }
}
