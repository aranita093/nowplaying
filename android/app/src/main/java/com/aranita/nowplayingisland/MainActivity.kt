package com.aranita.nowplayingisland

import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private lateinit var spotify: SpotifyAuth
    private val settings by lazy { getSharedPreferences("island_settings", MODE_PRIVATE) }
    private var connected by mutableStateOf(false)
    private var mediaAccess by mutableStateOf(false)
    private var androidMediaEnabled by mutableStateOf(true)
    private var spotifyConnectEnabled by mutableStateOf(false)
    private var message by mutableStateOf("Elegí de dónde querés detectar la música.")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        spotify = SpotifyAuth(this)
        refreshState()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize(), color = Color(0xFF101014)) {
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
                            if (Settings.canDrawOverlays(this)) startForegroundService(Intent(this, IslandOverlayService::class.java))
                        }
                    )
                }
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
    onStart: () -> Unit
) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("NowPlaying Island", style = MaterialTheme.typography.headlineMedium, color = Color.White)
        Spacer(Modifier.height(8.dp))
        Text("Una mini barra flotante para tu música. Portada pequeña, título y color de la canción.", color = Color(0xFFB8B8C2))
        Spacer(Modifier.height(22.dp))
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp), color = Color(0xFF1D2935)) {
            Column(Modifier.padding(14.dp)) {
                Text("Tu privacidad", color = Color.White, style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(5.dp))
                Text("El acceso multimedia permite leer el título, artista y portada de la sesión que está sonando para mostrarla en la mini barra. No se usa para leer mensajes ni enviar notificaciones a terceros. Podés desactivarlo cuando quieras en esta pantalla o desde los ajustes de Android.", color = Color(0xFFD0D9E2), style = MaterialTheme.typography.bodySmall)
            }
        }
        Spacer(Modifier.height(12.dp))
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(24.dp), color = Color(0xFF24242B)) {
            Column(Modifier.padding(16.dp)) {
                Text("Fuentes de reproducción", color = Color.White, style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Column(Modifier.weight(1f)) {
                        Text("Multimedia de Android", color = Color.White)
                        Text("YouTube Music, Apple Music y otras apps", color = Color(0xFFB8B8C2), style = MaterialTheme.typography.bodySmall)
                    }
                    Switch(checked = androidMediaEnabled, onCheckedChange = onAndroidMediaChanged)
                }
                Spacer(Modifier.height(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Column(Modifier.weight(1f)) {
                        Text("Spotify Connect", color = Color.White)
                        Text("También detecta lo que suena en la TV u otros dispositivos", color = Color(0xFFB8B8C2), style = MaterialTheme.typography.bodySmall)
                    }
                    Switch(checked = spotifyConnectEnabled, onCheckedChange = onSpotifyConnectChanged)
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        if (androidMediaEnabled && !hasMediaAccess) {
            Text("Para leer la música de otras apps, Android necesita que habilites el acceso multimedia.", color = Color(0xFFFFD28A), style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(6.dp))
            Button(onClick = onRequestMediaAccess, modifier = Modifier.fillMaxWidth()) {
                Text("Habilitar acceso multimedia de Android")
            }
        }
        if (spotifyConnectEnabled) {
            Spacer(Modifier.height(8.dp))
            Text(if (spotifyConnected) "✓ Spotify conectado" else "Spotify necesita autorización para consultar otros dispositivos.", color = Color(0xFFB8B8C2), style = MaterialTheme.typography.bodySmall)
            Button(onClick = onConnectSpotify, modifier = Modifier.fillMaxWidth()) {
                Text(if (spotifyConnected) "Volver a conectar Spotify" else "Conectar Spotify")
            }
        }
        Spacer(Modifier.height(12.dp))
        Text(message, color = Color(0xFFB8B8C2), style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(14.dp))
        if (!hasOverlayPermission) {
            Button(onClick = onGrantOverlay, modifier = Modifier.fillMaxWidth()) { Text("Permitir mostrar sobre otras apps") }
        } else {
            Button(onClick = onStart, modifier = Modifier.fillMaxWidth()) { Text("Activar mini barra") }
        }
        Spacer(Modifier.height(8.dp))
        Text(
            if (hasOverlayPermission) "Permiso de superposición concedido." else "Android necesita permiso para mostrar la barra encima de otras apps.",
            color = Color(0xFF9B9BA6), style = MaterialTheme.typography.bodySmall
        )
    }
}