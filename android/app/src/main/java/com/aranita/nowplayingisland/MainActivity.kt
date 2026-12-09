package com.aranita.nowplayingisland

import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.Manifest
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat

class MainActivity : ComponentActivity() {
    private lateinit var spotify: SpotifyAuth
    private val settings by lazy { getSharedPreferences("island_settings", MODE_PRIVATE) }
    private var connected by mutableStateOf(false)
    private var mediaAccess by mutableStateOf(false)
    private var notificationPermission by mutableStateOf(false)
    private var notificationPermissionAsked by mutableStateOf(false)
    private lateinit var notificationPermissionLauncher: androidx.activity.result.ActivityResultLauncher<String>
    private var androidMediaEnabled by mutableStateOf(true)
    private var spotifyConnectEnabled by mutableStateOf(false)
    private var message by mutableStateOf("Tu isla está lista para la música.")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        spotify = SpotifyAuth(this)
        notificationPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            notificationPermission = granted
            notificationPermissionAsked = true
            settings.edit().putBoolean("notification_permission_asked", true).apply()
            message = if (granted) "Notificaciones permitidas." else "Notificaciones rechazadas. Podés seguir; algunas funciones del aviso del servicio podrían estar limitadas."
        }
        refreshState()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(
                primary = Color(0xFFB7A7FF), secondary = Color(0xFF8DD8D0),
                surface = Color(0xFF1A1A22), background = Color(0xFF0B0B10)
            )) {
                HomeScreen(
                    hasOverlayPermission = Settings.canDrawOverlays(this),
                    hasMediaAccess = mediaAccess,
                    hasNotificationPermission = notificationPermission,
                    hasAskedNotificationPermission = notificationPermissionAsked,
                    spotifyConnected = connected,
                    androidMediaEnabled = androidMediaEnabled,
                    spotifyConnectEnabled = spotifyConnectEnabled,
                    message = message,
                    onRequestNotifications = {
                        if (Build.VERSION.SDK_INT >= 33) notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        else notificationPermission = true
                    },
                    onGrantOverlay = {
                        startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
                    },
                    onRequestMediaAccess = { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) },
                    onAndroidMediaChanged = {
                        androidMediaEnabled = it
                        settings.edit().putBoolean("android_media_enabled", it).apply()
                    },
                    onSpotifyConnectChanged = {
                        spotifyConnectEnabled = it
                        settings.edit().putBoolean("spotify_connect_enabled", it).apply()
                    },
                    onConnectSpotify = { startActivity(Intent(Intent.ACTION_VIEW, spotify.authorizationUri())) },
                    onStart = {
                        if (Settings.canDrawOverlays(this)) {
                            startForegroundService(Intent(this, IslandOverlayService::class.java))
                            message = "Isla activada. Está mostrando tu reproducción."
                        }
                    },
                    onStop = {
                        stopService(Intent(this, IslandOverlayService::class.java))
                        message = "Isla cerrada. Podés volver a activarla cuando quieras."
                    }
                )
            }
        }
        handleAuthIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        refreshState()
    }

    private fun refreshState() {
        connected = spotify.isConnected()
        mediaAccess = hasMediaNotificationAccess()
        notificationPermission = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        notificationPermissionAsked = settings.getBoolean("notification_permission_asked", false)
        androidMediaEnabled = settings.getBoolean("android_media_enabled", true)
        spotifyConnectEnabled = settings.getBoolean("spotify_connect_enabled", false)
    }

    private fun hasMediaNotificationAccess(): Boolean {
        val enabled = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: return false
        return enabled.split(':').any {
            ComponentName.unflattenFromString(it)?.packageName == packageName
        }
    }

    private fun handleAuthIntent(intent: Intent?) {
        val uri = intent?.data ?: return
        if (uri.scheme != "nowplayingisland" || uri.host != "callback") return
        val error = uri.getQueryParameter("error")
        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        Thread {
            try {
                if (error != null) throw IllegalStateException("Spotify canceló el permiso: " + error)
                if (code.isNullOrBlank() || !spotify.completeAuthorization(code, state))
                    throw IllegalStateException("No se pudo validar el inicio de sesión. Probá conectar de nuevo.")
                runOnUiThread {
                    connected = true
                    message = "Spotify conectado. Activá la mini barra para empezar."
                }
            } catch (e: Exception) {
                runOnUiThread { message = e.message ?: "No se pudo conectar con Spotify." }
            }
        }.start()
    }
}

@Composable
private fun HomeScreen(
    hasOverlayPermission: Boolean,
    hasMediaAccess: Boolean,
    hasNotificationPermission: Boolean,
    hasAskedNotificationPermission: Boolean,
    spotifyConnected: Boolean,
    androidMediaEnabled: Boolean,
    spotifyConnectEnabled: Boolean,
    message: String,
    onRequestNotifications: () -> Unit,
    onGrantOverlay: () -> Unit,
    onRequestMediaAccess: () -> Unit,
    onAndroidMediaChanged: (Boolean) -> Unit,
    onSpotifyConnectChanged: (Boolean) -> Unit,
    onConnectSpotify: () -> Unit,
    onStart: () -> Unit,
    onStop: () -> Unit
) {
    Column(
        Modifier.fillMaxSize().background(Color(0xFF0B0B10))
            .verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 28.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text("NOWPLAYING", color = Color(0xFFB7A7FF), style = MaterialTheme.typography.labelMedium)
            Text("Tu música, a la vista.", color = Color.White, style = MaterialTheme.typography.headlineMedium)
            Text("Una isla compacta que acompaña lo que estás escuchando.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodyMedium)
        }
        Surface(
            modifier = Modifier.fillMaxWidth().height(142.dp),
            shape = RoundedCornerShape(28.dp),
            color = Color.Transparent
        ) {
            Box(
                Modifier.background(Brush.linearGradient(listOf(Color(0xFF3A315C), Color(0xFF172D3C), Color(0xFF17171F))))
                    .padding(18.dp),
                contentAlignment = Alignment.Center
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Box(
                        Modifier.size(66.dp).background(Brush.linearGradient(listOf(Color(0xFFFFB86B), Color(0xFF9C75E8))), RoundedCornerShape(18.dp)),
                        contentAlignment = Alignment.Center
                    ) { Text("♫", color = Color.White, style = MaterialTheme.typography.headlineLarge) }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("VISTA PREVIA", color = Color(0xFFD2C9FF), style = MaterialTheme.typography.labelSmall)
                        Text("Nombre de la canción", color = Color.White, style = MaterialTheme.typography.titleMedium)
                        Text("Artista", color = Color(0xFFC1C0CD), style = MaterialTheme.typography.bodySmall)
                    }
                    Text("▮▯▮", color = Color.White, style = MaterialTheme.typography.titleMedium)
                }
            }
        }
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(24.dp), color = Color(0xFF1A1A22)) {
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Text("REPRODUCCIÓN", color = Color.White, style = MaterialTheme.typography.titleMedium)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Multimedia de Android", color = Color.White)
                        Text("YouTube Music, Apple Music y otras apps", color = Color(0xFFAAA9B6), style = MaterialTheme.typography.bodySmall)
                    }
                    Switch(checked = androidMediaEnabled, onCheckedChange = onAndroidMediaChanged)
                }
                HorizontalDivider(color = Color(0xFF353540))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Spotify Connect", color = Color.White)
                        Text("También detecta lo que suena en la TV u otros dispositivos", color = Color(0xFFAAA9B6), style = MaterialTheme.typography.bodySmall)
                    }
                    Switch(checked = spotifyConnectEnabled, onCheckedChange = onSpotifyConnectChanged)
                }
            }
        }
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(24.dp), color = Color(0xFF1A1A22)) {
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("CONFIGURACIÓN INICIAL", color = Color.White, style = MaterialTheme.typography.titleMedium)
                Text("Vamos permiso por permiso. Te explicamos para qué sirve y Android muestra su propia pantalla para que decidas.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                val nextStep = when {
                    !hasNotificationPermission && !hasAskedNotificationPermission -> 0
                    !hasOverlayPermission -> 1
                    androidMediaEnabled && !hasMediaAccess -> 2
                    else -> -1
                }
                when (nextStep) {
                    0 -> {
                        Text("PASO 1 DE 3 · NOTIFICACIONES", color = Color(0xFFD2C9FF), style = MaterialTheme.typography.labelMedium)
                        Text("Permite mostrar el aviso persistente mientras la isla está activa. No habilita leer tus notificaciones.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                        Button(onClick = onRequestNotifications, modifier = Modifier.fillMaxWidth()) { Text("Solicitar permiso") }
                        Text("Es opcional: si lo rechazás, podés continuar, aunque Android puede limitar cómo se muestra el aviso del servicio.", color = Color(0xFF888795), style = MaterialTheme.typography.bodySmall)
                    }
                    1 -> {
                        Text("PASO 2 DE 3 · MOSTRAR SOBRE OTRAS APPS", color = Color(0xFFD2C9FF), style = MaterialTheme.typography.labelMedium)
                        Text("Es lo que permite dibujar la mini isla por encima de YouTube Music, juegos y otras aplicaciones. Android abre su pantalla de Ajustes para que lo habilites.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                        Button(onClick = onGrantOverlay, modifier = Modifier.fillMaxWidth()) { Text("Abrir permiso de superposición") }
                    }
                    2 -> {
                        Text("PASO 3 DE 3 · ACCESO A SESIONES MULTIMEDIA", color = Color(0xFFD2C9FF), style = MaterialTheme.typography.labelMedium)
                        Text("Permite detectar el título, artista y portada de lo que está sonando, por ejemplo en Spotify, YouTube Music o Apple Music. No permite leer tus chats. Android requiere que lo actives manualmente en Ajustes.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                        Button(onClick = onRequestMediaAccess, modifier = Modifier.fillMaxWidth()) { Text("Abrir acceso multimedia") }
                    }
                    else -> {
                        Text("✓ CONFIGURACIÓN COMPLETA", color = Color(0xFF9DDCCF), style = MaterialTheme.typography.titleSmall)
                        Text("Los permisos necesarios están listos. Podés activar la isla.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                        if (!hasNotificationPermission) {
                            Text("Notificaciones opcionales no concedidas. No te volveremos a preguntar automáticamente.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = onRequestNotifications) { Text("Volver a solicitar notificaciones") }
                        }
                    }
                }
                HorizontalDivider(color = Color(0xFF353540))
                Text("Estado: " + listOf(
                    if (hasNotificationPermission) "notificaciones ✓" else "notificaciones opcionales pendientes",
                    if (hasOverlayPermission) "superposición ✓" else "superposición pendiente",
                    if (hasMediaAccess) "multimedia ✓" else "multimedia pendiente"
                ).joinToString(" · "), color = Color(0xFF9DDCCF), style = MaterialTheme.typography.bodySmall)
                Text("El acceso multimedia solo se usa para mostrar la reproducción en la isla. Spotify Connect es independiente y opcional.", color = Color(0xFF888795), style = MaterialTheme.typography.bodySmall)
            }
        }
        if (spotifyConnectEnabled) {
            Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = Color(0xFF1A1A22)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (spotifyConnected) "✓ Spotify conectado" else "Spotify necesita autorización.", color = Color.White)
                    Button(onClick = onConnectSpotify, modifier = Modifier.fillMaxWidth()) {
                        Text(if (spotifyConnected) "Volver a conectar Spotify" else "Conectar Spotify")
                    }
                }
            }
        }
        Text(message, color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = onStart, modifier = Modifier.weight(1f), enabled = hasOverlayPermission) { Text("Activar isla") }
            OutlinedButton(onClick = onStop, modifier = Modifier.weight(1f)) { Text("Cerrar isla") }
        }
        Text("La cámara queda en el centro de la isla. El título se desplaza si no entra completo.", color = Color(0xFF777684), style = MaterialTheme.typography.bodySmall)
    }
}
