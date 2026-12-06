package fr.zapette.tv.player

import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Tracks
import androidx.media3.datasource.HttpDataSource
import fr.zapette.tv.data.Stream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Turns player errors into French messages, and recovers from the ones that can be fixed. */
object PlaybackErrors {

    /** A live stream may drop for a moment: worth one silent retry. */
    val NETWORK = setOf(
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
        PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
    )

    /** The add-on announced the wrong format (DASH instead of HLS…). */
    val MANIFEST = setOf(
        PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
        PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
        PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
        PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
    )

    /**
     * Why the picture plays without sound: the stream has no audio track, or none the TV
     * can decode. Null when the sound is fine, or before the tracks are known.
     */
    fun audioProblem(tracks: Tracks): String? {
        if (tracks.groups.none { it.type == C.TRACK_TYPE_VIDEO }) return null
        val audio = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (audio.isEmpty()) return "Le flux de la chaîne n'a pas de son.  [AUDIO absent]".also { fr.zapette.tv.engine.Journal.add("lecteur!", it) }
        if (audio.any { it.isSupported }) return null
        val codecs = audio.flatMap { g -> (0 until g.length).mapNotNull { g.getTrackFormat(it).sampleMimeType } }
            .distinct().joinToString(",").ifEmpty { "inconnu" }
        return "Le son de ce flux n'est pas lisible par la TV.  [AUDIO $codecs]"
    }

    /** A French message, then the code to copy when reporting it: the error and the site that answered. */
    fun message(e: PlaybackException): String {
        fr.zapette.tv.engine.Journal.add("lecteur!", "${code(e)} ${e.errorCodeName} " +
            generateSequence<Throwable>(e) { it.cause }.joinToString(" <- ") { "${it.javaClass.simpleName}: ${it.message}" })
        return "${text(e)}  [${code(e)}]"
    }

    private fun text(e: PlaybackException): String {
        val http = httpCode(e)
        return when {
            http == 401 || http == 403 ->
                "Accès refusé par la chaîne ($http). Le flux est peut-être géo-restreint ou réservé aux abonnés."
            http == 404 || http == 410 -> "Ce flux n'est plus disponible ($http)."
            http != null -> "Le serveur de la chaîne a répondu une erreur $http."
            e.errorCode in PlaybackException.ERROR_CODE_DRM_UNSPECIFIED..PlaybackException.ERROR_CODE_DRM_LICENSE_EXPIRED ->
                "Ce programme est protégé (DRM) et la licence n'a pas pu être obtenue sur cet appareil."
            e.errorCode in NETWORK -> "Connexion au flux impossible. Vérifiez votre accès internet."
            e.errorCode in PlaybackException.ERROR_CODE_DECODER_INIT_FAILED..PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED ->
                "Ce format vidéo n'est pas pris en charge par votre appareil."
            else -> "Erreur de lecture."
        }
    }

    /** E.g. "LECTEUR HTTP 403 dm-live.akamaized.net": who refused, without the rest of the address (tokens). */
    private fun code(e: PlaybackException): String {
        val parts = mutableListOf("LECTEUR")
        val http = httpCode(e)
        parts += if (http != null) "HTTP $http" else e.errorCodeName.removePrefix("ERROR_CODE_")
        val host = generateSequence<Throwable>(e) { it.cause }.filterIsInstance<HttpDataSource.HttpDataSourceException>()
            .firstNotNullOfOrNull { it.dataSpec.uri.host }
        if (host != null) parts += host
        return parts.joinToString(" ")
    }

    private fun httpCode(e: PlaybackException): Int? =
        generateSequence<Throwable>(e) { it.cause }.filterIsInstance<HttpDataSource.InvalidResponseCodeException>()
            .firstOrNull()?.responseCode

    /** Result of [redetect]: a stream to play again, or the message to show. */
    class Fix(val stream: Stream?, val message: String)

    /** Looks at what the stream URL really returns and corrects the announced format. */
    suspend fun redetect(stream: Stream): Fix {
        val found = withContext(Dispatchers.IO) { runCatching { StreamPlayer.sniff(stream) }.getOrNull() }
        return when {
            found?.manifest != null && found.manifest != stream.manifest -> Fix(stream.copy(manifest = found.manifest), "")
            found != null && found.manifest == null -> Fix(
                null,
                "Le flux envoyé par la chaîne n'est pas lisible (réponse HTTP ${found.httpCode})" +
                    (if (found.body.isNotBlank()) " :\n« ${redact(found.body)} »" else ".") +
                    "  [LECTEUR FORMAT ${host(stream)}]",
            )
            else -> Fix(null, "Le flux envoyé par la chaîne n'est pas lisible (format ${stream.manifest.uppercase()}).  " +
                "[LECTEUR FORMAT ${host(stream)}]")
        }
    }

    private fun host(stream: Stream) = runCatching { java.net.URI(stream.url).host }.getOrNull() ?: "?"

    /** Masks tokens that a channel may echo in an error page. */
    private fun redact(text: String) = text.replace(
        Regex("((?:token|password|signature|authorization)\"?\\s*[=:]\\s*\"?)[^\"&\\s,}]+", RegexOption.IGNORE_CASE),
        "$1***",
    )
}
