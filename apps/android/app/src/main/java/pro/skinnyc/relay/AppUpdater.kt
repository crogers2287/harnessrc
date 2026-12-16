package pro.skinnyc.relay

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** What the gateway's GET /api/android/latest publishes. */
data class UpdateInfo(val versionCode: Long, val versionName: String, val sha256: String, val size: Long)

private val sha256Hex = Regex("^[0-9a-f]{64}$")

fun parseUpdate(value: JSONObject): UpdateInfo? {
    val code = value.optLong("versionCode")
    val sha = value.optString("sha256").lowercase()
    val size = value.optLong("size")
    if (code <= 0 || size <= 0 || !sha256Hex.matches(sha)) return null
    return UpdateInfo(code, value.optString("versionName").ifBlank { "build $code" }, sha, size)
}

/** Never downgrade or reinstall: only a strictly higher versionCode is an update. */
fun shouldInstall(installed: Long, update: UpdateInfo?) = update != null && update.versionCode > installed

fun sha256Of(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}

/**
 * Checks the gateway for a newer signed build and installs it with a PackageInstaller session.
 * Downloads use the app's normal authenticated HTTPS client; the APK must match the published
 * size and sha256 and carry this package name before Android sees it. Android itself still
 * enforces that the update is signed with the installed app's key.
 */
object AppUpdater {
    const val ACTION = "pro.skinnyc.relay.UPDATE_STATUS"
    private const val RESUME_INTERVAL = 30 * 60 * 1000L

    /** User-visible progress, e.g. "Updating to v0.1.43…". Blank when idle. */
    var status by mutableStateOf("")
    var failed by mutableStateOf(false)
    var checking by mutableStateOf(false)
    private var lastCheck = 0L

    private fun installed(context: Context): Long {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        return if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    }

    /** On start and on resume, at most every 30 minutes. */
    suspend fun checkThrottled(vm: RelayModel, context: Context) {
        if (System.currentTimeMillis() - lastCheck < RESUME_INTERVAL) return
        check(vm, context, manual = false)
    }

    suspend fun check(vm: RelayModel, context: Context, manual: Boolean) {
        if (checking) return
        checking = true
        lastCheck = System.currentTimeMillis()
        try {
            val latest = try {
                parseUpdate(vm.api.api("/api/android/latest"))
            } catch (e: ApiFailure) {
                if (e.status == 404) null else throw e
            }
            val current = installed(context)
            if (latest == null) {
                // 404: this gateway has no published APK (or predates /api/android/latest). Not "up to date".
                if (manual) { failed = true; status = "No update is published on this gateway, so Relay can't check. Install updates from chat for now." }
                return
            }
            if (!shouldInstall(current, latest)) {
                if (manual) { failed = false; status = "Relay is up to date (${BuildConfig.VERSION_NAME})." }
                return
            }
            latest!!
            // Never interrupt a message or attachment on its way to the gateway.
            if (vm.sending || vm.uploading > 0) {
                if (manual) { failed = false; status = "Update v${latest.versionName} waits until sending finishes." }
                lastCheck = 0
                return
            }
            if (!context.packageManager.canRequestPackageInstalls()) {
                failed = true
                status = "Allow Relay to install updates, then check again."
                if (manual) context.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
                return
            }
            failed = false
            status = "Updating to v${latest.versionName}…"
            val apk = download(vm, context, latest)
            install(context, apk)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            if (manual || status.startsWith("Updating")) { failed = true; status = "Update failed: ${e.message ?: "unknown error"}" }
        } finally {
            checking = false
        }
    }

    private suspend fun download(vm: RelayModel, context: Context, update: UpdateInfo): File {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val apk = File(dir, "relay-${update.versionCode}.apk")
        vm.api.downloadTo("/api/android/apk", apk)
        withContext(Dispatchers.IO) {
            check(apk.length() == update.size) { "download size does not match the published release" }
            check(sha256Of(apk) == update.sha256) { "download checksum does not match the published release" }
            @Suppress("DEPRECATION")
            val archive = context.packageManager.getPackageArchiveInfo(apk.path, 0)
                ?: error("the download is not an Android package")
            check(archive.packageName == context.packageName) { "the download is a different app" }
            check(archive.longVersionCode == update.versionCode && archive.longVersionCode > installed(context)) {
                "the download is not the published newer version"
            }
        }
        return apk
    }

    private suspend fun install(context: Context, apk: File) = withContext(Dispatchers.IO) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
            // Android 12+ skips the prompt when Relay installed itself last; otherwise it asks.
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("relay.apk", 0, apk.length()).use { out ->
                    apk.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val intent = Intent(context, UpdateReceiver::class.java).setAction(ACTION).setPackage(context.packageName)
                // Mutable: the installer adds the status extras to this explicit intent.
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                session.commit(PendingIntent.getBroadcast(context, id, intent, flags).intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        } finally {
            apk.delete()
        }
    }
}

/** Receives the PackageInstaller session result; not exported, reached only by its explicit PendingIntent. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AppUpdater.ACTION) return
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    else intent.getParcelableExtra(Intent.EXTRA_INTENT)) ?: return
                AppUpdater.status = "Confirm the Relay update to continue."
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> AppUpdater.status = ""
            else -> {
                AppUpdater.failed = true
                AppUpdater.status = if (status == PackageInstaller.STATUS_FAILURE_ABORTED) "Update cancelled."
                    else "Update failed: ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"}"
            }
        }
    }
}

@Composable
fun UpdateBanner() {
    val text = AppUpdater.status
    if (text.isBlank()) return
    Surface(
        color = if (AppUpdater.failed) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
        shape = MaterialTheme.shapes.small,
    ) {
        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            if (!AppUpdater.failed && text.startsWith("Updating")) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            Text(text, Modifier.weight(1f).padding(horizontal = 8.dp), style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = { AppUpdater.status = ""; AppUpdater.failed = false }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Dismiss") }
        }
    }
}
