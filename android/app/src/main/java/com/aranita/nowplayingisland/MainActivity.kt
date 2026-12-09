package com.aranita.nowplayingisland

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private lateinit var spotify: SpotifyAuth
    private var connected by mutableStateOf(false)
    private var message by mutableStateOf("Conectá Spotify para mostrar lo que suena, incluso desde Spotify Connect.")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        spotify = SpotifyAuth(this)
        connected = spotify.isConnected()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize(), color = Color(0xFF101014)) {
                    HomeScreen(
                        hasOverlayPermission = Settings.canDrawOverlays(this),
                        spotifyConnected = connected,
                        message = message,
                        onGrantOverlay = {
                            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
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

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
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
    spotifyConnected: Boolean,
    message: String,
    onGrantOverlay: () -> Unit,
    onConnectSpotify: () -> Unit,
    onStart: () -> Unit
) {
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center) {
        Text("NowPlaying Island", style = MaterialTheme.typography.headlineMedium, color = Color.White)
        Spacer(Modifier.height(8.dp))
        Text("Una mini barra flotante para tu música. Portada pequeña, título y color de la canción.", color = Color(0xFFB8B8C2))
        Spacer(Modifier.height(28.dp))
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(28.dp), color = Color(0xFF24242B)) {
            Column(Modifier.padding(16.dp)) {
                Text(if (spotifyConnected) "✓   Spotify conectado" else "♫   Conectá tu Spotify", color = Color.White)
                Spacer(Modifier.height(4.dp))
                Text(message, color = Color(0xFFB8B8C2), style = MaterialTheme.typography.bodySmall)
            }
        }
        Spacer(Modifier.height(24.dp))
        Button(onClick = onConnectSpotify, modifier = Modifier.fillMaxWidth()) {
            Text(if (spotifyConnected) "Volver a conectar Spotify" else "Conectar Spotify")
        }
        Spacer(Modifier.height(10.dp))
        if (!hasOverlayPermission) {
            Button(onClick = onGrantOverlay, modifier = Modifier.fillMaxWidth()) { Text("Permitir mostrar sobre otras apps") }
        } else {
            Button(onClick = onStart, modifier = Modifier.fillMaxWidth()) { Text("Activar mini barra") }
        }
        Spacer(Modifier.height(12.dp))
        Text(
            if (hasOverlayPermission) "Permiso de superposición concedido." else "Android necesita permiso para mostrar la barra encima de otras apps.",
            color = Color(0xFF9B9BA6), style = MaterialTheme.typography.bodySmall
        )
    }
}