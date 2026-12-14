package fr.zapette.tv.engine

import android.os.Build
import android.util.Base64
import fr.zapette.tv.BuildConfig
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.zip.Deflater

/**
 * What happened lately (channels started, streams, errors), kept in memory to help find
 * why a channel does not play. Shown as a QR code: [qrText] compresses it to fit.
 * Passwords and tokens are masked before a line is kept.
 */
object Journal {
    private const val MAX_LINES = 600
    private const val MAX_LINE = 700
    /** What one QR code holds in byte mode, with the least error correction, minus a margin. */
    private const val QR_BYTES = 2_800

    private val lines = ArrayDeque<String>()
    private val clock = SimpleDateFormat("HH:mm:ss", Locale.FRANCE)

    fun add(source: String, text: String) {
        val line = "${clock.format(Date())} $source ${mask(text).replace('\n', '⏎')}".take(MAX_LINE)
        synchronized(lines) {
            lines.addLast(line)
            while (lines.size > MAX_LINES) lines.removeFirst()
        }
    }

    /** The journal compressed for a QR code: "ZJ1:" then base64 of the deflated text. Newest lines first kept. */
    fun qrText(addonVersion: String): String {
        val header = "Zapette ${BuildConfig.VERSION_NAME} · extension $addonVersion · Android ${Build.VERSION.RELEASE} · ${Build.MANUFACTURER} ${Build.MODEL}"
        val all = synchronized(lines) { lines.toList() }
        // As many of the last lines as fit
        var low = 0
        var high = all.size
        var best = pack(header, emptyList())
        while (low <= high) {
            val count = (low + high) / 2
            val packed = pack(header, all.takeLast(count))
            if (packed.length <= QR_BYTES) {
                best = packed
                low = count + 1
            } else {
                high = count - 1
            }
        }
        return best
    }

    private fun pack(header: String, kept: List<String>): String {
        val input = (listOf(header) + kept).joinToString("\n").toByteArray(Charsets.UTF_8)
        val deflater = Deflater(Deflater.BEST_COMPRESSION)
        deflater.setInput(input)
        deflater.finish()
        val out = ByteArray(input.size + 64)
        val size = deflater.deflate(out)
        deflater.end()
        return "ZJ1:" + Base64.encodeToString(out, 0, size, Base64.NO_WRAP)
    }

    /** Query strings carry tokens: only the start of each address is kept. Secrets are masked. */
    private fun mask(text: String): String = text
        .replace(Regex("(https?://[^\\s?#\"']+)\\?[^\\s\"']*"), "$1?…")
        .replace(Regex("(data:[^,\\s]*,)\\S{16,}"), "$1…")
        .replace(
            Regex("((?:password|passwd|token|signature|authorization|apikey|api_key|secret)\"?'?\\s*[=:]\\s*\"?'?)[^\"'&\\s,}]+", RegexOption.IGNORE_CASE),
            "$1***",
        )
}
