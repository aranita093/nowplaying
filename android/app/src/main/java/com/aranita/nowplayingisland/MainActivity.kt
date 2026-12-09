package com.aranita.nowplayingisland

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize(), color = Color(0xFF101014)) {
                    HomeScreen(
                        hasOverlayPermission = Settings.canDrawOverlays(this),
                        onGrantOverlay = {
                            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                Uri.parse("package:$packageName")))
                        },
                        onStart = {
                            if (Settings.canDrawOverlays(this)) {
                                startForegroundService(Intent(this, IslandOverlayService::class.java))
                            }
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun HomeScreen(
    hasOverlayPermission: Boolean,
    onGrantOverlay: () -> Unit,
    onStart: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("NowPlaying Island", style = MaterialTheme.typography.headlineMedium, color = Color.White)
        Spacer(Modifier.height(8.dp))
        Text(
            "Una mini barra flotante para tu música. Siempre compacta, con portada pequeña y color de la canción.",
            color = Color(0xFFB8B8C2)
        )
        Spacer(Modifier.height(28.dp))
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(28.dp),
            color = Color(0xFF24242B)
        ) {
            Column(Modifier.padding(16.dp)) {
                Text("♫   Tu música, sin ocupar pantalla", color = Color.White)
                Spacer(Modifier.height(4.dp))
                Text("La conexión con Spotify llega en la siguiente etapa.", color = Color(0xFFB8B8C2))
            }
        }
        Spacer(Modifier.height(24.dp))
        if (!hasOverlayPermission) {
            Button(onClick = onGrantOverlay, modifier = Modifier.fillMaxWidth()) {
                Text("Permitir mostrar sobre otras apps")
            }
        } else {
            Button(onClick = onStart, modifier = Modifier.fillMaxWidth()) {
                Text("Activar mini barra")
            }
        }
        Spacer(Modifier.height(12.dp))
        Text(
            if (hasOverlayPermission) "Permiso de superposición concedido." else "Necesitamos un permiso de Android para mostrar la barra encima de otras apps.",
            color = Color(0xFF9B9BA6),
            style = MaterialTheme.typography.bodySmall
        )
    }
}
