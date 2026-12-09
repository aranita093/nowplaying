package com.aranita.nowplayingisland

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.ComponentName
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.MediaMetadata
import android.media.session.MediaSessionManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.palette.graphics.Palette
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.sin

private class MiniVisualizer(context: android.content.Context) : View(context) {
    private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        alpha = 220
    }
    var isPlaying: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val barWidth = dp(3).toFloat()
        val gap = dp(3).toFloat()
        val centerY = height / 2f
        val phase = if (isPlaying) android.os.SystemClock.uptimeMillis() / 180.0 else 0.0
        for (i in 0..2) {
            val wave = if (isPlaying) (sin(phase + i * 1.35) + 1.0) / 2.0 else 0.18
            val barHeight = dp(5).toFloat() + dp(17).toFloat() * wave.toFloat()
            val left = (width - (barWidth * 3 + gap * 2)) / 2f + i * (barWidth + gap)
            canvas.drawRoundRect(left, centerY - barHeight / 2f, left + barWidth,
                centerY + barHeight / 2f, barWidth, barWidth, barPaint)
        }
        if (isPlaying) postInvalidateDelayed(90)
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}

private data class IslandTrack(
    val title: String,
    val artist: String?,
    val bitmap: Bitmap?,
    val imageUrl: String?,
    val isPlaying: Boolean,
    val sourceKey: String
)

class IslandOverlayService : Service() {
    private var windowManager: WindowManager? = null
    private var islandView: LinearLayout? = null
    private var titleView: TextView? = null
    private var artistView: TextView? = null
    private var visualizerView: MiniVisualizer? = null
    private var coverView: ImageView? = null
    private var islandBackground: GradientDrawable? = null
    private val handler = Handler(Looper.getMainLooper())
    private val spotify by lazy { SpotifyAuth(this) }
    private val prefs by lazy { getSharedPreferences("island_settings", MODE_PRIVATE) }
    private var lastArtworkKey: String? = null
    @Volatile private var polling = false

    private val pollTask = object : Runnable {
        override fun run() {
            if (!polling) return
            Thread {
                try {
                    val localTrack = if (prefs.getBoolean("android_media_enabled", true)) readAndroidMedia() else null
                    val track = localTrack ?: if (prefs.getBoolean("spotify_connect_enabled", false)) {
                        spotify.currentlyPlaying()?.let {
                            IslandTrack(it.title, it.artist, null, it.imageUrl, it.isPlaying, "spotify:" + (it.imageUrl ?: it.title))
                        }
                    } else null

                    val artworkKey = track?.sourceKey
                    val artworkChanged = track != null && artworkKey != lastArtworkKey
                    val bitmap = if (!artworkChanged) null else when {
                        track?.bitmap != null -> track.bitmap
                        track?.imageUrl != null -> downloadCover(track.imageUrl)
                        else -> null
                    }
                    if (artworkChanged) lastArtworkKey = artworkKey

                    handler.post {
                        if (track == null) {
                            titleView?.text = "Esperando música"
                            artistView?.text = ""
                            visualizerView?.isPlaying = false
                            titleView?.alpha = 0.7f
                            if (lastArtworkKey != null) {
                                lastArtworkKey = null
                                clearArtwork()
                            }
                        } else {
                            titleView?.text = track.title
                            artistView?.text = track.artist?.takeIf { it.isNotBlank() } ?: ""
                            titleView?.alpha = if (track.isPlaying) 1f else 0.65f
                            artistView?.alpha = if (track.isPlaying) 0.72f else 0.48f
                            visualizerView?.isPlaying = track.isPlaying
                            if (artworkChanged) {
                                if (bitmap != null) applyCover(bitmap) else clearArtwork()
                            }
                        }
                    }
                } catch (_: Exception) {
                    handler.post { titleView?.text = "No se pudo leer la música" }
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

    private fun readAndroidMedia(): IslandTrack? {
        return try {
            val manager = getSystemService(MEDIA_SESSION_SERVICE) as MediaSessionManager
            val listener = ComponentName(this, MediaNotificationListener::class.java)
            val sessions = manager.getActiveSessions(listener)
            val controller = sessions.firstOrNull { it.playbackState?.state == android.media.session.PlaybackState.STATE_PLAYING }
                ?: return null
            val metadata = controller.metadata ?: return null
            val title = metadata.getString(MediaMetadata.METADATA_KEY_TITLE)
                ?: metadata.getString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE)
                ?: return null
            val artist = metadata.getString(MediaMetadata.METADATA_KEY_ARTIST)
            val bitmap = metadata.getBitmap(MediaMetadata.METADATA_KEY_ART)
                ?: metadata.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART)
                ?: metadata.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON)
            val state = controller.playbackState?.state
            IslandTrack(
                title = title,
                artist = metadata.getString(MediaMetadata.METADATA_KEY_ARTIST),
                bitmap = bitmap,
                imageUrl = null,
                isPlaying = state == android.media.session.PlaybackState.STATE_PLAYING,
                sourceKey = "android:" + controller.packageName + ":" + title + ":" +
                    (metadata.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: "") + ":" +
                    (metadata.getString(MediaMetadata.METADATA_KEY_ALBUM) ?: "")
            )
        } catch (_: SecurityException) {
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun showIsland() {
        if (!Settings.canDrawOverlays(this) || islandView != null) return
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(7), dp(6), dp(10), dp(6))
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
        val metadata = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(9), 0, dp(5), 0)
        }
        val title = TextView(this).apply {
            text = "Buscando música…"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        titleView = title
        metadata.addView(title, LinearLayout.LayoutParams(dp(132), dp(18)))
        val artist = TextView(this).apply {
            text = ""
            setTextColor(Color.WHITE)
            textSize = 10f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        artistView = artist
        metadata.addView(artist, LinearLayout.LayoutParams(dp(132), dp(15)))
        root.addView(metadata, LinearLayout.LayoutParams(dp(137), dp(36)))
        val visualizer = MiniVisualizer(this)
        visualizerView = visualizer
        root.addView(visualizer, LinearLayout.LayoutParams(dp(20), dp(30)))
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, dp(48),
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

    private fun clearArtwork() {
        coverView?.setImageDrawable(null)
        coverView?.setBackgroundColor(Color.rgb(65, 65, 75))
        islandBackground?.setColor(Color.rgb(29, 29, 34))
        islandView?.invalidate()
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
            .setContentText("Mostrando la reproducción multimedia.")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        polling = false
        handler.removeCallbacksAndMessages(null)
        islandView?.let { try { windowManager?.removeView(it) } catch (_: Exception) {} }
        islandView = null
        visualizerView = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "nowplaying_island"
        private const val NOTIFICATION_ID = 93
        private const val POLL_INTERVAL_MS = 5_000L
    }
}