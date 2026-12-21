package pro.skinnyc.relay

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class ApiFailure(val status: Int, message: String) : IOException(message)

class RelayApi(var base: String = DEFAULT_ENDPOINT, var tailnetIp: String = "") {
    companion object {
        const val DEFAULT_ENDPOINT = ""
    }

    val client =
        OkHttpClient.Builder()
            .dns(object : Dns {
                override fun lookup(hostname: String) = TailnetDns(base.toHttpUrlOrNull()?.host.orEmpty(), tailnetIp).lookup(hostname)
            })
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(130, TimeUnit.SECONDS)
            .callTimeout(135, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .followRedirects(false)
            .build()

    fun request(path: String) =
        Request.Builder()
            .url(base.trimEnd('/') + path)
            .header("X-RC-Request", "1")
            .header("Origin", base.trimEnd('/'))

    suspend fun execute(request: Request, http: OkHttpClient = client): Response = suspendCancellableCoroutine { continuation ->
        val call = http.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    if (continuation.isActive) continuation.resume(response) else response.close()
                }
            }
        )
    }

    suspend fun api(path: String, method: String = "GET", body: JSONObject? = null, generation: String? = null, timeoutSeconds: Long? = null): JSONObject {
        val payload =
            if (method == "GET") null
            else (body?.toString() ?: "{}").toRequestBody("application/json".toMediaType())
        val builder = request(path).method(method, payload)
        if (generation != null) builder.header("X-RC-Generation", generation)
        val http = timeoutSeconds?.let {
            client.newBuilder().readTimeout(it, TimeUnit.SECONDS).callTimeout(it + 5, TimeUnit.SECONDS).build()
        } ?: client
        return jsonResponse(builder.build(), http)
    }

    suspend fun binary(path: String, bytes: ByteArray): JSONObject =
        jsonResponse(
            request(path)
                .post(bytes.toRequestBody("application/octet-stream".toMediaType()))
                .build()
        )

    private suspend fun jsonResponse(request: Request, http: OkHttpClient = client): JSONObject =
        withContext(Dispatchers.IO) {
            execute(request, http).use { response ->
                val value =
                    runCatching { JSONObject(response.body?.string() ?: "{}") }
                        .getOrElse { JSONObject() }
                if (!response.isSuccessful)
                    throw ApiFailure(
                        response.code,
                        value.str("error").ifBlank { "Gateway returned ${response.code}" },
                    )
                value
            }
        }

    private fun downloadFailure(response: Response): ApiFailure {
        val reason = runCatching { JSONObject(response.body?.string() ?: "{}").str("error") }.getOrDefault("")
        return ApiFailure(response.code, reason.ifBlank { "Could not download this file (${response.code})" })
    }

    suspend fun bytes(path: String): ByteArray =
        withContext(Dispatchers.IO) {
            execute(request(path).build()).use { response ->
                if (!response.isSuccessful)
                    throw downloadFailure(response)
                response.body?.bytes() ?: byteArrayOf()
            }
        }

    suspend fun downloadTo(path: String, file: java.io.File) = withContext(Dispatchers.IO) {
        // No total time limit: a large video on a slow link is fine as long as bytes keep arriving.
        execute(request(path).build(), client.newBuilder().callTimeout(0, TimeUnit.SECONDS).build()).use { response ->
            if (!response.isSuccessful) throw downloadFailure(response)
            val body = response.body ?: error("The gateway returned no file")
            body.byteStream().use { input -> file.outputStream().use { output -> copyDownload(input, output, body.contentLength()) } }
        }
    }

    // Pings fail a half-open socket so the listener reconnects instead of going silently stale.
    fun websocket(listener: WebSocketListener): WebSocket = websocket("/ws", listener)

    fun websocket(path: String, listener: WebSocketListener): WebSocket =
        client.newBuilder().pingInterval(15, TimeUnit.SECONDS).build()
            .newWebSocket(request(path).build(), listener)
}
