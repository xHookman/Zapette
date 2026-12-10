package fr.zapette.tv.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Text
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import fr.zapette.tv.ui.isBack
import fr.zapette.tv.ui.isOk
import fr.zapette.tv.ui.touchControls
import fr.zapette.tv.ui.theme.Z
import fr.zapette.tv.ui.theme.ZType

/** The help journal as a QR code, to scan with a phone. OK or Retour closes it. */
@Composable
fun JournalScreen(text: String, onDone: () -> Unit) {
    val focus = remember { FocusRequester() }
    val matrix = remember(text) {
        runCatching {
            QRCodeWriter().encode(
                text, BarcodeFormat.QR_CODE, 0, 0,
                mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.L, EncodeHintType.MARGIN to 2),
            )
        }.getOrNull()
    }
    Box(
        Modifier
            .fillMaxSize()
            .background(Z.Bg)
            .focusRequester(focus)
            .onPreviewKeyEvent { event ->
                val e = event.nativeKeyEvent
                if (event.type == KeyEventType.KeyDown && e.repeatCount == 0 && (e.isOk() || e.isBack())) onDone()
                true
            }
            .focusable()
            .touchControls(onTap = onDone),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (matrix != null) Qr(matrix, Modifier.size(560.dp))
            else Text("Le journal n'a pas pu être mis en QR code.", style = ZType.Body, color = Z.Text)
            Spacer(Modifier.width(48.dp))
            Column(Modifier.width(380.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Text("Journal pour l'aide", style = ZType.Headline, color = Z.Text)
                Text(
                    "Scannez ce code avec l'appareil photo du téléphone, puis copiez le texte obtenu " +
                        "(il commence par ZJ1:) et envoyez-le tel quel.",
                    style = ZType.Body, color = Z.Muted,
                )
                Text(
                    "Il contient les dernières étapes : chaînes lancées, adresses des flux, erreurs. " +
                        "Mots de passe et jetons sont masqués.",
                    style = ZType.Body, color = Z.Muted,
                )
                Text("OK, Retour ou toucher l'écran pour fermer", style = ZType.Label, color = Z.Faint, modifier = Modifier.padding(top = 10.dp))
            }
        }
    }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
}

/** Black squares on white, whatever the theme: what phone cameras read best. */
@Composable
private fun Qr(matrix: BitMatrix, modifier: Modifier) {
    Canvas(modifier.background(Color.White)) {
        val cell = size.minDimension / matrix.width
        for (y in 0 until matrix.height) for (x in 0 until matrix.width) {
            if (matrix[x, y]) drawRect(Color.Black, Offset(x * cell, y * cell), Size(cell + 0.5f, cell + 0.5f))
        }
    }
}
