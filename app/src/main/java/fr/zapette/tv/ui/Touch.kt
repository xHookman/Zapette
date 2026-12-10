package fr.zapette.tv.ui

import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import kotlin.math.abs

/**
 * Touch for phones and tablets, on screens otherwise driven by the remote: taps, a long
 * press and swipes, each mapped to what a key already does. Buttons and lists inside the
 * screen keep their own clicks: they take the touch before this.
 */
fun Modifier.touchControls(
    onTap: () -> Unit = {},
    onDoubleTap: (() -> Unit)? = null,
    onLongPress: (() -> Unit)? = null,
    /** +1 for a swipe up, -1 for a swipe down. */
    onSwipeVertical: ((Int) -> Unit)? = null,
    /** +1 for a swipe to the right, -1 for a swipe to the left. */
    onSwipeHorizontal: ((Int) -> Unit)? = null,
): Modifier = this
    .pointerInput(onTap, onDoubleTap, onLongPress) {
        detectTapGestures(
            onTap = { onTap() },
            onDoubleTap = onDoubleTap?.let { { _: Offset -> it() } },
            onLongPress = onLongPress?.let { { _: Offset -> it() } },
        )
    }
    .then(
        if (onSwipeVertical == null && onSwipeHorizontal == null) Modifier
        else Modifier.pointerInput(onSwipeVertical, onSwipeHorizontal) {
            val threshold = 60.dp.toPx()
            var total = Offset.Zero
            detectDragGestures(
                onDragStart = { total = Offset.Zero },
                onDrag = { change, amount ->
                    change.consume()
                    total += amount
                },
                onDragEnd = {
                    val (dx, dy) = total
                    when {
                        abs(dy) > abs(dx) && abs(dy) > threshold -> onSwipeVertical?.invoke(if (dy < 0) 1 else -1)
                        abs(dx) > threshold -> onSwipeHorizontal?.invoke(if (dx > 0) 1 else -1)
                    }
                },
            )
        },
    )
