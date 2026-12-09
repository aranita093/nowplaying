package com.aranita.nowplayingisland

import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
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

class MainActivity : ComponentActivity() {
    private lateinit var spotify: SpotifyAuth
    private val settings by lazy { getSharedPreferences("island_settings", MODE_PRIVATE) }
    private var connected by mutableStateOf(false)
    private var mediaAccess by mutableStateOf(false)
    private var androidMediaEnabled by mutableStateOf(true)
    private var spotifyConnectEnabled by mutableStateOf(false)
    private var message by mutableStateOf("Tu isla está lista para la música.")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        spotify = SpotifyAuth(this)
        refreshState()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(
                primary = Color(0xFFB7A7FF), secondary = Color(0xFF8DD8D0),
                surface = Color(0xFF1A1A22), background = Color(0xFF0B0B10)
            )) {
                HomeScreen(
                    hasOverlayPermission = Settings.canDrawOverlays(this),
                    hasMediaAccess = mediaAccess,
                    spotifyConnected = connected,
                    androidMediaEnabled = androidMediaEnabled,
                    spotifyConnectEnabled = spotifyConnectEnabled,
                    message = message,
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
    spotifyConnected: Boolean,
    androidMediaEnabled: Boolean,
    spotifyConnectEnabled: Boolean,
    message: String,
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
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("PERMISOS Y PRIVACIDAD", color = Color.White, style = MaterialTheme.typography.titleMedium)
                Text("El acceso multimedia lee el título, artista y portada de la sesión activa para mostrarla en la isla. No se usa para leer mensajes ni enviar notificaciones a terceros.", color = Color(0xFFB9B8C5), style = MaterialTheme.typography.bodySmall)
                if (androidMediaEnabled && !hasMediaAccess) {
                    Button(onClick = onRequestMediaAccess, modifier = Modifier.fillMaxWidth()) { Text("Habilitar acceso multimedia") }
                } else {
                    Text(if (hasMediaAccess) "✓ Acceso multimedia habilitado" else "Acceso multimedia desactivado", color = Color(0xFF9DDCCF), style = MaterialTheme.typography.bodySmall)
                }
                if (!hasOverlayPermission) {
                    Button(onClick = onGrantOverlay, modifier = Modifier.fillMaxWidth()) { Text("Permitir mostrar sobre otras apps") }
                } else {
                    Text("✓ Permiso para mostrar la isla habilitado", color = Color(0xFF9DDCCF), style = MaterialTheme.typography.bodySmall)
                }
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
