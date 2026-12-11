package pro.skinnyc.relay

import androidx.compose.ui.platform.LocalDensity



import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalView

import android.content.Intent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.io.File
import java.util.UUID

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun GalleryViewer(vm: RelayModel, images: List<GalleryImage>, startIndex: Int, onDismiss: () -> Unit) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        // Android places this dialog below the status bar but lays it out at full display height, so
        // the bottom of the content falls behind the navigation bar. Pad by the hidden amount.
        val dialogView = LocalView.current
        val density = LocalDensity.current
        var hiddenBottom by remember { mutableStateOf(0.dp) }
        DisposableEffect(dialogView) {
            val update = {
                val frame = android.graphics.Rect()
                dialogView.getWindowVisibleDisplayFrame(frame)
                val location = IntArray(2)
                dialogView.getLocationOnScreen(location)
                val hidden = location[1] + dialogView.height - frame.bottom
                hiddenBottom = with(density) { hidden.coerceAtLeast(0).toDp() }
            }
            val listener = android.view.ViewTreeObserver.OnGlobalLayoutListener { update() }
            dialogView.viewTreeObserver.addOnGlobalLayoutListener(listener)
            dialogView.post { update() }
            onDispose { dialogView.viewTreeObserver.removeOnGlobalLayoutListener(listener) }
        }
        Surface(Modifier.fillMaxSize(), color = Color.Black) {
            val scope = rememberCoroutineScope()
            val listState = rememberLazyListState()
            var zoomed by remember { mutableStateOf(false) }
            val pager = rememberPagerState(initialPage = startIndex.coerceIn(0, images.lastIndex)) { images.size }
            val page = pager.currentPage
            val image = images[page]
            val context = LocalContext.current
            val fileSaver = LocalFileSaver.current
            var shareError by remember { mutableStateOf("") }
            Column(
                Modifier
                    .fillMaxWidth()
                    .fillMaxHeight()
                    .padding(bottom = hiddenBottom)
            ) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = image.title,
                        color = Color.White,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Text(
                        text = "${page + 1} / ${images.size}",
                        color = Color.White,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
                    )
                    ActionIcon(
                        Icons.Outlined.Download,
                        "Save image",
                        onClick = { fileSaver(image.path, image.name) }
                    )
                    ActionIcon(
                        Icons.Outlined.Share,
                        "Share image",
                        onClick = {
                            scope.launch {
                                try {
                                    val root = File(context.cacheDir, "shared").apply { mkdirs() }
                                    val folder = File(root, UUID.randomUUID().toString()).apply { mkdirs() }
                                    val file = File(folder, File(image.name).name.ifBlank { "image" })
                                    vm.api.downloadTo(image.path, file)
                                    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
                                    val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "image/*"
                                    val intent = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    intent.clipData = android.content.ClipData.newRawUri(image.name, uri)
                                    context.startActivity(Intent.createChooser(intent, "Share ${image.name}"))
                                } catch (e: Exception) {
                                    if (e is CancellationException) throw e
                                    shareError = e.message ?: "Sharing failed"
                                }
                            }
                        }
                    )
                    ActionIcon(Icons.Outlined.Close, "Close image viewer", onClick = onDismiss)
                }
                if (shareError.isNotBlank()) {
                    Text(
                        text = shareError,
                        color = Color.Red,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(horizontal = 12.dp)
                    )
                }
                HorizontalPager(
                    state = pager,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    beyondViewportPageCount = 1,
                    userScrollEnabled = !zoomed,
                    key = { images[it].key }
                ) { pageIndex ->
                    val pageImage = images[pageIndex]
                    ZoomableImage(
                        url = vm.api.base + pageImage.path,
                        title = pageImage.title,
                        currentPage = page,
                        onZoomedChange = { zoomed = it }
                    )
                }
                if (images.size > 1) {
                    LaunchedEffect(page) {
                        listState.animateScrollToItem(page)
                    }
                    LazyRow(
                        state = listState,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp)
                    ) {
                        itemsIndexed(images) { i, thumb ->
                            AsyncImage(
                                model = vm.api.base + thumb.path,
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .size(56.dp)
                                    .clip(RoundedCornerShape(6.dp))
                                    .border(
                                        2.dp,
                                        if (i == page) MaterialTheme.colorScheme.primary else Color.Transparent,
                                        RoundedCornerShape(6.dp)
                                    )
                                    .clickable { scope.launch { pager.animateScrollToPage(i) } }
                                    .semantics { contentDescription = "Show image ${i + 1}" }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ZoomableImage(
    url: String,
    title: String,
    currentPage: Int,
    onZoomedChange: (Boolean) -> Unit
) {
    var scale by remember { mutableStateOf(ZoomMath.MIN) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var container by remember { mutableStateOf(IntSize.Zero) }

    LaunchedEffect(currentPage) {
        scale = ZoomMath.MIN
        offset = Offset.Zero
    }
    LaunchedEffect(scale) {
        onZoomedChange(scale > 1.01f)
    }

    Box(
        Modifier
            .fillMaxSize()
            .clipToBounds()
            .onSizeChanged { container = it }
            .pointerInput(Unit) {
                detectTapGestures(onDoubleTap = { tap ->
                    if (scale > 1f) {
                        scale = ZoomMath.MIN
                        offset = Offset.Zero
                    } else {
                        val w = container.width.toFloat()
                        val h = container.height.toFloat()
                        val c = tap - Offset(w / 2f, h / 2f)
                        scale = 2.5f
                        offset = Offset(
                            ZoomMath.clampOffset(-c.x * (2.5f - 1f), 2.5f, w, w),
                            ZoomMath.clampOffset(-c.y * (2.5f - 1f), 2.5f, h, h)
                        )
                    }
                })
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        val zoom = event.calculateZoom()
                        val pan = event.calculatePan()
                        if (event.changes.size > 1 || scale > 1.01f) {
                            val w = container.width.toFloat()
                            val h = container.height.toFloat()
                            val s0 = scale
                            val s1 = ZoomMath.clampScale(s0 * zoom)
                            // No pointer is pressed on the final (release) event: there is no centroid.
                            val centroid = event.calculateCentroid(useCurrent = true)
                            val c = if (centroid.isSpecified) centroid - Offset(w / 2f, h / 2f) else Offset.Zero
                            val moved = (offset - c) * (s1 / s0) + c + pan
                            scale = s1
                            offset = if (s1 <= 1.01f) {
                                Offset.Zero
                            } else {
                                Offset(
                                    ZoomMath.clampOffset(moved.x, s1, w, w),
                                    ZoomMath.clampOffset(moved.y, s1, h, h)
                                )
                            }
                            event.changes.forEach { it.consume() }
                        }
                    } while (event.changes.any { it.pressed })
                }
            }
    ) {
        AsyncImage(
            model = url,
            contentDescription = title,
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                }
        )
    }
}