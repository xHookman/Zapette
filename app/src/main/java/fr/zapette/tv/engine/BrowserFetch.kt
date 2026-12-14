package fr.zapette.tv.engine

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import fr.zapette.tv.data.Stream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * Downloads a text through the system's web browser engine (WebView), as if a page of
 * a site's own origin asked for it.
 *
 * Why: Dailymotion's playlist server (cdndirector, behind Cloudflare) refuses, more or
 * less often depending on the hour, requests that do not look like a real browser (403),
 * whatever the headers: the player's and the add-on's alike. The same address opened by
 * Chrome on a computer is always served. A WebView *is* Chrome, so it is served too.
 * Only the playlist goes through here; the qualities and the sound it lists are on
 * another server that accepts the player.
 */
object BrowserFetch {

    private const val TIMEOUT_MS = 12_000L
    private val main = Handler(Looper.getMainLooper())

    /** Streams whose playlist must be fetched by the browser engine. */
    fun needed(stream: Stream): Boolean =
        stream.url.startsWith("https://cdndirector.dailymotion.com/", ignoreCase = true)

    /**
     * The stream with its playlist fetched by the browser engine and handed whole to the
     * player (data: address); the stream unchanged when that fails.
     */
    suspend fun prepare(context: Context, stream: Stream): Stream {
        if (!needed(stream)) return stream
        val (status, text) = fetch(context, stream.url, "https://www.dailymotion.com/")
            ?: return stream.also { Journal.add("lecteur", "dailymotion: navigateur sans réponse, le lecteur essaie seul") }
        if (status != 200 || !text.startsWith("#EXTM3U")) {
            Journal.add("lecteur", "dailymotion: navigateur refusé ($status), le lecteur essaie seul")
            return stream
        }
        Journal.add("lecteur", "dailymotion: liste lue par le navigateur (${text.lines().size} lignes)")
        val body = absolute(stream.url, text)
        val data = "data:application/x-mpegURL;base64," +
            Base64.encodeToString(body.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        return stream.copy(url = data, manifest = "hls")
    }

    /** Relative addresses in the playlist, made absolute (a data: address has no base). */
    private fun absolute(base: String, text: String): String {
        val root = java.net.URI(base)
        fun abs(u: String) = runCatching { root.resolve(u).toString() }.getOrDefault(u)
        return text.lines().joinToString("\n") { raw ->
            val line = raw.trim()
            when {
                line.isEmpty() -> line
                !line.startsWith("#") -> abs(line)
                else -> line.replace(Regex("URI=\"([^\"]+)\"")) { "URI=\"${abs(it.groupValues[1])}\"" }
            }
        }
    }

    /** (HTTP status, body), or null when nothing came back in time. */
    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    suspend fun fetch(context: Context, url: String, origin: String): Pair<Int, String>? {
        val result = CompletableDeferred<Pair<Int, String>>()
        var view: WebView? = null
        try {
            return withTimeoutOrNull(TIMEOUT_MS) {
                withContext(Dispatchers.Main) {
                    val web = WebView(context.applicationContext)
                    view = web
                    web.settings.javaScriptEnabled = true
                    web.addJavascriptInterface(object {
                        @JavascriptInterface
                        fun done(status: Int, body: String) { result.complete(status to body) }
                    }, "ZapetteFetch")
                    web.webViewClient = object : WebViewClient() {
                        override fun onPageFinished(page: WebView, address: String?) {
                            val js = "fetch(${JSONObject.quote(url)}, {credentials: 'omit'})" +
                                ".then(r => r.text().then(t => ZapetteFetch.done(r.status, t)))" +
                                ".catch(e => ZapetteFetch.done(0, String(e)));"
                            page.evaluateJavascript(js, null)
                        }
                    }
                    // An empty page "of" the site: the request leaves from its origin,
                    // as it does on the site itself
                    web.loadDataWithBaseURL(origin, "<html><body></body></html>", "text/html", "utf-8", null)
                }
                result.await()
            }
        } catch (t: Throwable) {
            Journal.add("lecteur", "dailymotion: navigateur indisponible (${t.javaClass.simpleName})")
            return null
        } finally {
            view?.let { web -> main.post { runCatching { web.stopLoading(); web.destroy() } } }
        }
    }
}
