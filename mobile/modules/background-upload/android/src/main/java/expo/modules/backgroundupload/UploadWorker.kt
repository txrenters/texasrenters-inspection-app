package expo.modules.backgroundupload

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Sends one upload, in a foreground service when Android allows one.
 *
 * Until now an Android upload was an OkHttp request inside the app's process
 * and lived exactly as long as that process: a technician who swiped the app
 * away, or a phone that reclaimed it after the shift's location service
 * stopped at 6 PM, lost whatever was in flight, and nothing sent the rest
 * until the app was opened again. WorkManager keeps the work in its own
 * database, starts it again after the process is gone, and waits for a
 * connection when there is none.
 *
 * The notification is the price of running with the app closed: Android shows
 * one for every foreground service, and it is what tells the technician their
 * videos are still going.
 */
internal class UploadWorker(context: Context, parameters: WorkerParameters) :
  CoroutineWorker(context, parameters) {

  override suspend fun getForegroundInfo(): ForegroundInfo =
    foregroundInfo(applicationContext, DEFAULT_TITLE)

  override suspend fun doWork(): Result {
    val id = inputData.getString(ID) ?: return Result.failure()
    val record = UploadStore.record(applicationContext, id)
    // Forgotten by JavaScript, or already over.
    if (record == null || record.optString("state") == "finished") return Result.success()
    val request = UploadStore.request(applicationContext, id)
    if (request == null) {
      // Over, with nothing to send: said so, or the app would wait on it for good.
      finish(id, Outcome(error = "The upload's details were lost before it was sent."))
      return Result.failure()
    }

    try {
      setForeground(foregroundInfo(applicationContext, request.optString("title", DEFAULT_TITLE)))
    } catch (cause: CancellationException) {
      throw cause
    } catch (cause: Exception) {
      // Android 12 and later refuse a foreground service started from the
      // background -- a retry WorkManager runs after the app was closed. It is
      // sent as ordinary work instead, which Android stops after ten minutes;
      // the next run resumes from Cloudflare's offset.
    }

    return try {
      val outcome = TRANSFERS.withPermit { send(id, request) }
      finish(id, outcome)
      Result.success()
    } catch (cause: CancellationException) {
      // Stopped by Android -- the connection went, or the time ran out.
      // WorkManager runs it again.
      throw cause
    } catch (cause: IOException) {
      if (runAttemptCount + 1 >= MAX_ATTEMPTS) {
        finish(id, Outcome(error = cause.message ?: "The upload could not reach the server."))
        Result.failure()
      } else {
        Result.retry()
      }
    } catch (cause: Exception) {
      finish(id, Outcome(error = cause.message ?: "The upload did not finish."))
      Result.failure()
    }
  }

  private fun finish(id: String, outcome: Outcome) {
    val record = UploadStore.finish(
      applicationContext,
      id,
      outcome.status,
      outcome.headers,
      outcome.body,
      outcome.error,
    ) ?: return
    UploadEvents.emit("onUploadFinished", UploadStore.toJs(record))
  }

  private suspend fun send(id: String, request: JSONObject): Outcome {
    val file = File(request.getString("file"))
    if (!file.exists()) return Outcome(error = "The file to upload is no longer on this device.")
    val url = request.getString("url")
    val method = request.optString("method", "POST")
    val headers = request.optJSONObject("headers") ?: JSONObject()
    val length = file.length()

    /**
     * Where Cloudflare's copy ends, for a recording sent by tus.
     *
     * A retry after a dropped connection must carry on from there: Cloudflare
     * refuses a second upload from byte 0 of a recording it already has part
     * of. iOS needs no equivalent; its session sends each upload once, and the
     * app's own queue resumes whatever it could not finish.
     */
    var offset = 0L
    if (request.optBoolean("tusResume")) {
      val head = Request.Builder().url(url).head().header("Tus-Resumable", TUS_VERSION).build()
      CLIENT.newCall(head).await().use { response ->
        if (!response.isSuccessful) return Outcome(status = response.code, headers = headersOf(response))
        offset = response.header("Upload-Offset")?.toLongOrNull() ?: 0L
      }
      if (offset >= length) {
        return Outcome(status = 204, headers = mapOf("Upload-Offset" to offset.toString()))
      }
    }

    val report = { sent: Long ->
      UploadStore.progress(id, offset + sent, length)
      UploadEvents.emit(
        "onUploadProgress",
        mapOf("id" to id, "bytesSent" to (offset + sent).toDouble(), "bytesTotal" to length.toDouble()),
      )
    }
    val form = request.optJSONObject("multipart")
    val contentType = headers.keys().asSequence()
      .firstOrNull { it.equals("Content-Type", ignoreCase = true) }
      ?.let { headers.optString(it).toMediaTypeOrNull() }
    val body: RequestBody = if (form != null) {
      val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
      val parameters = form.optJSONObject("parameters") ?: JSONObject()
      for (name in parameters.keys()) builder.addFormDataPart(name, parameters.optString(name))
      builder.addFormDataPart(
        form.optString("fieldName", "file"),
        form.optString("fileName", file.name),
        FileBody(file, 0L, form.optString("mimeType").toMediaTypeOrNull(), report),
      )
      builder.build()
    } else {
      FileBody(file, offset, contentType, report)
    }

    val builder = Request.Builder().url(url).method(method, body)
    for (name in headers.keys()) {
      // The body names its own type: a form's carries its boundary.
      if (name.equals("Content-Type", ignoreCase = true)) continue
      builder.header(name, headers.optString(name))
    }
    if (request.optBoolean("tusResume")) builder.header("Upload-Offset", offset.toString())

    return CLIENT.newCall(builder.build()).await().use { response ->
      Outcome(
        status = response.code,
        headers = headersOf(response),
        body = response.peekBody(MAX_RESPONSE_BYTES).string(),
      )
    }
  }

  private data class Outcome(
    val status: Int? = null,
    val headers: Map<String, String>? = null,
    val body: String? = null,
    val error: String? = null,
  )

  /** A file, or the rest of one from `offset`, read from disk as it is sent. */
  private class FileBody(
    private val file: File,
    private val offset: Long,
    private val type: MediaType?,
    private val onProgress: (Long) -> Unit,
  ) : RequestBody() {
    override fun contentType(): MediaType? = type

    override fun contentLength(): Long = file.length() - offset

    override fun writeTo(sink: BufferedSink) {
      RandomAccessFile(file, "r").use { input ->
        input.seek(offset)
        val buffer = ByteArray(64 * 1024)
        var sent = 0L
        var reportedAt = 0L
        val total = contentLength()
        while (sent < total) {
          val read = input.read(buffer, 0, minOf(buffer.size.toLong(), total - sent).toInt())
          if (read < 0) break
          sink.write(buffer, 0, read)
          sent += read
          val now = System.currentTimeMillis()
          if (now - reportedAt >= 1_000 || sent >= total) {
            reportedAt = now
            onProgress(sent)
          }
        }
      }
    }
  }

  companion object {
    const val ID = "id"
    const val DEFAULT_TITLE = "Sending inspection videos and photos"
    private const val CHANNEL_ID = "background-uploads"
    private const val NOTIFICATION_ID = 0x5452 // "TR"
    private const val TUS_VERSION = "1.0.0"
    private const val MAX_RESPONSE_BYTES = 64L * 1024
    /** Network failures before an upload is given back to the app to decide. */
    private const val MAX_ATTEMPTS = 10

    /**
     * Two transfers at once, as the app's queue had: more would split a weak
     * signal so thin that every upload link ran out before its video arrived.
     */
    private val TRANSFERS = Semaphore(2)

    private val CLIENT: OkHttpClient by lazy {
      OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(2, TimeUnit.MINUTES)
        .readTimeout(2, TimeUnit.MINUTES)
        .build()
    }

    private fun headersOf(response: Response): Map<String, String> =
      response.headers.names().associateWith { response.header(it).orEmpty() }

    private fun foregroundInfo(context: Context, title: String): ForegroundInfo {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
          manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Uploads", NotificationManager.IMPORTANCE_LOW).apply {
              description = "Shown while videos and photos are sent to the office."
              setShowBadge(false)
            },
          )
        }
      }
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val open = launch?.let {
        PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
      val notification = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_upload)
        .setContentTitle(title)
        .setContentText("This keeps going if you leave the app.")
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .apply { if (open != null) setContentIntent(open) }
        .build()
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        ForegroundInfo(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        ForegroundInfo(NOTIFICATION_ID, notification)
      }
    }
  }
}

/** An OkHttp call as a suspending one, cancelled with the coroutine. */
private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
  continuation.invokeOnCancellation { cancel() }
  enqueue(
    object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        if (continuation.isActive) continuation.resumeWithException(e)
      }

      override fun onResponse(call: Call, response: Response) {
        if (continuation.isActive) continuation.resume(response) else response.close()
      }
    },
  )
}
