package pro.skinnyc.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Colours of the web Workbench (apps/web/src/workbench.css, --wb-* tokens), so the app and the
 * web client look the same. Keep the two in step when either changes.
 */
@Immutable
data class WorkbenchColors(
    val bg: Color,
    val panel: Color,
    val rail: Color,
    val top: Color,
    val tabs: Color,
    val line: Color,
    val text: Color,
    val muted: Color,
    val subtle: Color,
    val blue: Color,
    val accent: Color,
    val accentLine: Color,
    val green: Color,
    val amber: Color,
    val red: Color,
    val hover: Color,
    val field: Color,
    val fieldLine: Color,
    val user: Color,
    val userRule: Color,
    val tool: Color,
    val file: Color,
    val fileLine: Color,
    val composerLine: Color,
    val composerFocus: Color,
    val active: Color,
    val activeText: Color,
    val term: Color,
    val termHead: Color,
    val status: Color,
    val dialog: Color,
    val dialogLine: Color,
    val notice: Color,
    val noticeText: Color,
)

val WorkbenchDark =
    WorkbenchColors(
        bg = Color(0xFF18191B), panel = Color(0xFF202124), rail = Color(0xFF1C1D20), top = Color(0xFF1C1D20),
        tabs = Color(0xFF1E1F22), line = Color(0xFF34363B), text = Color(0xFFE1E3E7), muted = Color(0xFF969BA5),
        subtle = Color(0xFF737984), blue = Color(0xFF8BB4FF), accent = Color(0xFF3672D4), accentLine = Color(0xFF4A83E3),
        green = Color(0xFF76C5A0), amber = Color(0xFFE6B76F), red = Color(0xFFE98F8F), hover = Color(0xFF2A2C31),
        field = Color(0xFF24262A), fieldLine = Color(0xFF393B41), user = Color(0xFF202226), userRule = Color(0xFF515B6B),
        tool = Color(0xFF1C1E21), file = Color(0xFF222428), fileLine = Color(0xFF383C42), composerLine = Color(0xFF4B505B),
        composerFocus = Color(0xFF7297D1), active = Color(0xFF303846), activeText = Color(0xFFEFF4FF), term = Color(0xFF151618),
        termHead = Color(0xFF222428), status = Color(0xFF222428), dialog = Color(0xFF232529), dialogLine = Color(0xFF555B66),
        notice = Color(0xFF302A22), noticeText = Color(0xFFE8CFA8),
    )

val WorkbenchAmoled =
    WorkbenchDark.copy(
        bg = Color.Black, panel = Color(0xFF0C0C0D), rail = Color(0xFF070708), top = Color(0xFF070708),
        tabs = Color(0xFF070708), line = Color(0xFF2A2B2F), field = Color(0xFF121214), user = Color(0xFF111214),
        tool = Color(0xFF0C0D0F), file = Color(0xFF101113), term = Color.Black, termHead = Color(0xFF0C0C0D),
        status = Color(0xFF0C0C0D), dialog = Color(0xFF111214), hover = Color(0xFF1A1B1F),
    )

val WorkbenchLight =
    WorkbenchColors(
        bg = Color(0xFFF7F7F8), panel = Color(0xFFEEEFF1), rail = Color(0xFFE6E7EA), top = Color(0xFFE6E7EA),
        tabs = Color(0xFFEBECEE), line = Color(0xFFD3D5DA), text = Color(0xFF1E2126), muted = Color(0xFF5C626C),
        subtle = Color(0xFF6F7580), blue = Color(0xFF2F63B8), accent = Color(0xFF3672D4), accentLine = Color(0xFF4A83E3),
        green = Color(0xFF2E7D5B), amber = Color(0xFF8A5A00), red = Color(0xFFB3261E), hover = Color(0xFFE0E2E6),
        field = Color.White, fieldLine = Color(0xFFCDD0D6), user = Color(0xFFECEEF1), userRule = Color(0xFF8D96A5),
        tool = Color(0xFFF1F2F4), file = Color(0xFFF1F2F4), fileLine = Color(0xFFD3D5DA), composerLine = Color(0xFFB9BDC5),
        composerFocus = Color(0xFF3977D9), active = Color(0xFFD9E3F3), activeText = Color(0xFF13243D), term = Color(0xFFF4F4F5),
        termHead = Color(0xFFE6E7EA), status = Color(0xFFE6E7EA), dialog = Color.White, dialogLine = Color(0xFFC4C8CF),
        notice = Color(0xFFFBF1E1), noticeText = Color(0xFF6B4A12),
    )

val LocalWorkbench = staticCompositionLocalOf { WorkbenchDark }

/** The current Workbench palette, for components that need a token Material has no slot for. */
val wb: WorkbenchColors
    @Composable get() = LocalWorkbench.current

/** Corner radius of the web Workbench (--wb-radius: 3px). */
val WorkbenchShape = RoundedCornerShape(3.dp)

private fun scheme(c: WorkbenchColors, dark: Boolean): ColorScheme {
    // Text-like accent (links, text buttons, selected tabs) is --wb-blue; filled buttons use --wb-accent.
    val base = if (dark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = c.blue,
        onPrimary = if (dark) Color(0xFF10233F) else Color.White,
        primaryContainer = c.active,
        onPrimaryContainer = c.activeText,
        secondary = c.blue,
        onSecondary = if (dark) Color(0xFF10233F) else Color.White,
        secondaryContainer = c.active,
        onSecondaryContainer = c.activeText,
        tertiary = c.green,
        background = c.bg,
        onBackground = c.text,
        surface = c.bg,
        onSurface = c.text,
        surfaceVariant = c.field,
        onSurfaceVariant = c.muted,
        surfaceTint = Color.Transparent,
        inverseSurface = c.text,
        inverseOnSurface = c.bg,
        error = c.red,
        onError = if (dark) Color(0xFF3A0D0D) else Color.White,
        errorContainer = if (dark) Color(0xFF3A2224) else Color(0xFFFBE4E4),
        onErrorContainer = if (dark) Color(0xFFF3C4C4) else Color(0xFF6B1414),
        outline = c.composerLine,
        outlineVariant = c.line,
        scrim = Color(0x99000000),
        surfaceBright = c.hover,
        surfaceDim = c.bg,
        surfaceContainerLowest = c.term,
        surfaceContainerLow = c.rail,
        surfaceContainer = c.panel,
        surfaceContainerHigh = c.dialog,
        surfaceContainerHighest = c.field,
    )
}

private val WorkbenchShapes =
    Shapes(
        // Web parity (REQ-023): --wb-radius is 6px for menus, fields and chips.
        extraSmall = RoundedCornerShape(6.dp),
        small = RoundedCornerShape(6.dp),
        medium = RoundedCornerShape(6.dp),
        large = RoundedCornerShape(6.dp),
        extraLarge = RoundedCornerShape(8.dp),
    )

private fun style(size: Int, line: Int, weight: FontWeight = FontWeight.Normal, spacing: Float = 0f) =
    TextStyle(fontFamily = FontFamily.SansSerif, fontSize = size.sp, lineHeight = line.sp, fontWeight = weight, letterSpacing = spacing.sp)

private val WorkbenchType =
    Typography(
        headlineLarge = style(26, 32, FontWeight.SemiBold),
        headlineMedium = style(22, 28, FontWeight.SemiBold),
        headlineSmall = style(19, 25, FontWeight.SemiBold),
        titleLarge = style(17, 23, FontWeight.SemiBold),
        titleMedium = style(15, 21, FontWeight.SemiBold),
        titleSmall = style(14, 19, FontWeight.SemiBold),
        bodyLarge = style(16, 25),
        bodyMedium = style(14, 20),
        bodySmall = style(12, 17),
        labelLarge = style(14, 19, FontWeight.Medium),
        labelMedium = style(12, 16, FontWeight.Medium),
        labelSmall = style(11, 15, FontWeight.Medium, 0.4f),
    )

// accent: the old per-device accent setting. The web Workbench has one accent, so it is ignored.
@Suppress("UNUSED_PARAMETER")
@Composable
fun RelayTheme(mode: String = "system", accent: String = "teal", content: @Composable () -> Unit) {
    val dark = when (mode) {
        "light" -> false
        "dark", "amoled" -> true
        else -> isSystemInDarkTheme()
    }
    val colors = when {
        mode == "amoled" -> WorkbenchAmoled
        dark -> WorkbenchDark
        else -> WorkbenchLight
    }
    // System bar icons follow the app's theme setting, not just the phone's dark mode.
    val view = androidx.compose.ui.platform.LocalView.current
    if (!view.isInEditMode) androidx.compose.runtime.SideEffect {
        (view.context as? android.app.Activity)?.window?.let { window ->
            androidx.core.view.WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
    }
    androidx.compose.runtime.CompositionLocalProvider(LocalWorkbench provides colors) {
        MaterialTheme(colorScheme = scheme(colors, dark), typography = WorkbenchType, shapes = WorkbenchShapes) {
            // Every screen, including first-run Connect, draws on --wb-bg with --wb-text as content colour.
            Surface(Modifier.fillMaxSize(), color = colors.bg, contentColor = colors.text, content = content)
        }
    }
}

/*
 * Buttons in the Workbench style: 3px corners instead of Material's pills; the filled one uses
 * --wb-accent with a white label. Declared in this package so they take precedence over the
 * star-imported material3 versions everywhere in the app.
 */
@Composable
fun Button(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = WorkbenchShape,
    colors: ButtonColors = ButtonDefaults.buttonColors(containerColor = wb.accent, contentColor = Color.White),
    elevation: ButtonElevation? = null,
    border: BorderStroke? = null,
    contentPadding: PaddingValues = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
    content: @Composable RowScope.() -> Unit,
) = androidx.compose.material3.Button(
    onClick = onClick, modifier = modifier, enabled = enabled, shape = shape, colors = colors,
    elevation = elevation, border = border, contentPadding = contentPadding, content = content,
)

@Composable
fun OutlinedButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = WorkbenchShape,
    colors: ButtonColors = ButtonDefaults.outlinedButtonColors(contentColor = wb.text),
    border: BorderStroke? = BorderStroke(1.dp, wb.fieldLine),
    contentPadding: PaddingValues = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
    content: @Composable RowScope.() -> Unit,
) = androidx.compose.material3.OutlinedButton(
    onClick = onClick, modifier = modifier, enabled = enabled, shape = shape, colors = colors,
    border = border, contentPadding = contentPadding, content = content,
)

@Composable
fun TextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = WorkbenchShape,
    colors: ButtonColors = ButtonDefaults.textButtonColors(),
    contentPadding: PaddingValues = ButtonDefaults.TextButtonContentPadding,
    content: @Composable RowScope.() -> Unit,
) = androidx.compose.material3.TextButton(
    onClick = onClick, modifier = modifier, enabled = enabled, shape = shape, colors = colors,
    contentPadding = contentPadding, content = content,
)

@Composable
fun FilledTonalButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = WorkbenchShape,
    colors: ButtonColors = ButtonDefaults.filledTonalButtonColors(containerColor = wb.field, contentColor = wb.text),
    border: BorderStroke? = BorderStroke(1.dp, wb.fieldLine),
    contentPadding: PaddingValues = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
    content: @Composable RowScope.() -> Unit,
) = androidx.compose.material3.FilledTonalButton(
    onClick = onClick, modifier = modifier, enabled = enabled, shape = shape, colors = colors,
    border = border, contentPadding = contentPadding, content = content,
)
