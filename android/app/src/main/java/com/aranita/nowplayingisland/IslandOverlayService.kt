package com.aranita.nowplayingisland

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.palette.graphics.Palette
import java.net.HttpURLConnection
import java.net.URL

class IslandOverlayService : Service() {
    private var windowManager: WindowManager? = null
    private var islandView: LinearLayout? = null
    private var titleView: TextView? = null
    private var coverView: ImageView? = null
    private var islandBackground: GradientDrawable? = null
    private val handler = Handler(Looper.getMainLooper())
    private val spotify by lazy { SpotifyAuth(this) }
    private var lastImageUrl: String? = null
    @Volatile private var polling = false

    private val pollTask = object : Runnable {
        override fun run() {
            if (!polling) return
            Thread {
                try {
                    val track = spotify.currentlyPlaying()
                    val bitmap = if (track?.imageUrl != null && track.imageUrl != lastImageUrl) downloadCover(track.imageUrl) else null
                    if (track?.imageUrl != null) lastImageUrl = track.imageUrl
                    handler.post {
                        if (track == null) {
                            titleView?.text = "Esperando música"
                        } else {
                            titleView?.text = track.title
                            if (bitmap != null) applyCover(bitmap)
                            titleView?.alpha = if (track.isPlaying) 1f else 0.65f
                        }
                    }
                } catch (_: Exception) {
                    handler.post { titleView?.text = "Spotify sin conexión" }
                }
            }.start()
            handler.postDelayed(this, POLL_INTERVAL_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        showIsland()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (Settings.canDrawOverlays(this) && islandView == null) showIsland()
        if (!polling) {
            polling = true
            handler.post(pollTask)
        }
        return START_STICKY
    }

    private fun showIsland() {
        if (!Settings.canDrawOverlays(this) || islandView != null) return
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(7), dp(6), dp(14), dp(6))
            background = GradientDrawable().apply {
                setColor(Color.rgb(29, 29, 34))
                cornerRadius = dp(28).toFloat()
                setStroke(dp(1), Color.argb(45, 255, 255, 255))
            }
            elevation = dp(8).toFloat()
        }
        islandBackground = root.background as GradientDrawable
        val cover = ImageView(this).apply {
            setBackgroundColor(Color.rgb(65, 65, 75))
            scaleType = ImageView.ScaleType.CENTER_CROP
            contentDescription = "Portada del álbum"
        }
        coverView = cover
        root.addView(cover, LinearLayout.LayoutParams(dp(30), dp(30)))
        val title = TextView(this).apply {
            text = "Conectando Spotify…"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(9), 0, 0, 0)
        }
        titleView = title
        root.addView(title, LinearLayout.LayoutParams(dp(118), dp(30)))
        val dot = TextView(this).apply {
            text = "♪"
            setTextColor(Color.rgb(225, 225, 235))
            textSize = 17f
            gravity = Gravity.CENTER
        }
        root.addView(dot, LinearLayout.LayoutParams(dp(22), dp(30)))
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, dp(44),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(7)
        }
        try {
            windowManager?.addView(root, params)
            islandView = root
        } catch (_: Exception) { islandView = null }
    }

    private fun downloadCover(imageUrl: String): Bitmap? {
        val connection = (URL(imageUrl).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8_000
            readTimeout = 8_000
        }
        return try { connection.inputStream.use { BitmapFactory.decodeStream(it) } }
        finally { connection.disconnect() }
    }

    private fun applyCover(bitmap: Bitmap) {
        coverView?.setImageBitmap(bitmap)
        val palette = Palette.from(bitmap).maximumColorCount(12).generate()
        val picked = palette.dominantSwatch?.rgb ?: palette.vibrantSwatch?.rgb ?: Color.rgb(48, 48, 58)
        val dark = Color.rgb(
            (Color.red(picked) * 0.48f).toInt(),
            (Color.green(picked) * 0.48f).toInt(),
            (Color.blue(picked) * 0.48f).toInt()
        )
        islandBackground?.setColor(dark)
        islandView?.invalidate()
    }

    private fun createNotificationChannel() {
        val channel = NotificationChannel(CHANNEL_ID, "NowPlaying Island", NotificationManager.IMPORTANCE_LOW)
            .apply { description = "Mantiene activa la mini barra de música." }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("NowPlaying Island está activa")
            .setContentText("Mostrando la reproducción de Spotify.")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        polling = false
        handler.removeCallbacksAndMessages(null)
        islandView?.let { try { windowManager?.removeView(it) } catch (_: Exception) {} }
        islandView = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "nowplaying_island"
        private const val NOTIFICATION_ID = 93
        private const val POLL_INTERVAL_MS = 5_000L
    }
}