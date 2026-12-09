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
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Build
import android.os.Looper
import android.provider.Settings
import android.view.Choreographer
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.animation.ValueAnimator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.palette.graphics.Palette
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.sin

private class MiniVisualizer(context: android.content.Context) : View(context) {
    private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; alpha = 235 }
    private var phase = 0f
    private var animator: ValueAnimator? = null

    fun setPlaying(playing: Boolean) {
        if (playing && animator == null) {
            animator = ValueAnimator.ofFloat(0f, (Math.PI * 2).toFloat()).apply {
                duration = 1050L
                repeatCount = ValueAnimator.INFINITE
                interpolator = LinearInterpolator()
                addUpdateListener {
                    phase = it.animatedValue as Float
                    invalidate()
                }
                start()
            }
        } else if (!playing) {
            animator?.cancel()
            animator = null
            phase = 0f
            invalidate()
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val barWidth = dp(3).toFloat()
        val gap = dp(3).toFloat()
        val centerY = height / 2f
        for (i in 0..3) {
            val wave = if (animator != null) (sin(phase + i * 1.15) + 1.0) / 2.0 else 0.12
            val barHeight = dp(5).toFloat() + dp(18).toFloat() * wave.toFloat()
            val left = (width - (barWidth * 4 + gap * 3)) / 2f + i * (barWidth + gap)
            canvas.drawRoundRect(left, centerY - barHeight / 2f, left + barWidth,
                centerY + barHeight / 2f, barWidth, barWidth, barPaint)
        }
    }

    override fun onDetachedFromWindow() {
        animator?.cancel()
        animator = null
        super.onDetachedFromWindow()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}

private data class IslandTrack(
    val title: String,
    val artist: String?,
    val bitmap: Bitmap?,
    val imageUrl: String?,
    val artworkUri: Uri?,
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
    private var placeholderView: TextView? = null
    private var islandBackground: GradientDrawable? = null
    private val handler = Handler(Looper.getMainLooper())
    private val spotify by lazy { SpotifyAuth(this) }
    private val prefs by lazy { getSharedPreferences("island_settings", MODE_PRIVATE) }
    private var lastArtworkKey: String? = null
    @Volatile private var polling = false
    private var showVisualizer = false

    private val alternateTask = object : Runnable {
        override fun run() {
            showVisualizer = !showVisualizer
            val incoming = if (showVisualizer) visualizerView else titleView
            val outgoing = if (showVisualizer) titleView else visualizerView
            if (!showVisualizer) artistView?.apply { alpha = 1f; visibility = View.VISIBLE }
            incoming?.apply {
                alpha = 0f
                visibility = View.VISIBLE
                animate().alpha(1f).setDuration(320L).start()
            }
            outgoing?.animate()?.alpha(0f)?.setDuration(320L)?.withEndAction {
                outgoing.visibility = View.INVISIBLE
            }?.start()
            if (showVisualizer) artistView?.animate()?.alpha(0f)?.setDuration(220L)?.withEndAction {
                artistView?.visibility = View.INVISIBLE
            }?.start()
            handler.postDelayed(this, 5600L)
        }
    }

    private val pollTask = object : Runnable {
        override fun run() {
            if (!polling) return
            Thread {
                try {
                    val localTrack = if (prefs.getBoolean("android_media_enabled", true)) readAndroidMedia() else null
                    val track = localTrack ?: if (prefs.getBoolean("spotify_connect_enabled", false)) {
                        spotify.currentlyPlaying()?.let {
                            IslandTrack(it.title, it.artist, null, it.imageUrl, null, it.isPlaying, "spotify:" + (it.imageUrl ?: it.title))
                        }
                    } else null

                    val artworkKey = track?.sourceKey
                    val artworkChanged = track != null && artworkKey != lastArtworkKey
                    val bitmap = if (!artworkChanged) null else when {
                        track?.bitmap != null -> track.bitmap
                        track?.artworkUri != null -> loadArtworkUri(track.artworkUri)
                        track?.imageUrl != null -> downloadCover(track.imageUrl)
                        else -> null
                    }
                    if (artworkChanged) lastArtworkKey = artworkKey

                    handler.post {
                        if (track == null) {
                            titleView?.text = "Esperando música"
                            artistView?.text = "Reproducí algo para empezar"
                            visualizerView?.setPlaying(false)
                            if (lastArtworkKey != null) {
                                lastArtworkKey = null
                                clearArtwork()
                            }
                        } else {
                            titleView?.text = track.title
                            titleView?.isSelected = true
                            artistView?.text = track.artist?.takeIf { it.isNotBlank() } ?: ""
                            visualizerView?.setPlaying(track.isPlaying)
                            if (artworkChanged) {
                                if (bitmap != null) applyCover(bitmap) else clearArtwork(track.title)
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
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (Settings.canDrawOverlays(this) && islandView == null) showIsland()
        if (!polling) {
            polling = true
            handler.post(pollTask)
            handler.postDelayed(alternateTask, 5600L)
        }
        return START_STICKY
    }

    private fun readAndroidMedia(): IslandTrack? {
        return try {
            val manager = getSystemService(MEDIA_SESSION_SERVICE) as MediaSessionManager
            val listener = ComponentName(this, MediaNotificationListener::class.java)
            val sessions = manager.getActiveSessions(listener)
            val controller = sessions.firstOrNull { it.playbackState?.state == android.media.session.PlaybackState.STATE_PLAYING }
                ?: sessions.firstOrNull()
                ?: return null
            val metadata = controller.metadata ?: return null
            val title = metadata.getString(MediaMetadata.METADATA_KEY_TITLE)
                ?: metadata.getString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE)
                ?: return null
            val artist = metadata.getString(MediaMetadata.METADATA_KEY_ARTIST)
            val bitmap = metadata.getBitmap(MediaMetadata.METADATA_KEY_ART)
                ?: metadata.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART)
                ?: metadata.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON)
            val artworkUri = metadata.getString(MediaMetadata.METADATA_KEY_ART_URI)?.let(Uri::parse)
                ?: metadata.getString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI)?.let(Uri::parse)
            val state = controller.playbackState?.state
            IslandTrack(
                title = title,
                artist = artist,
                bitmap = bitmap,
                imageUrl = null,
                artworkUri = artworkUri,
                isPlaying = state == android.media.session.PlaybackState.STATE_PLAYING,
                sourceKey = "android:" + controller.packageName + ":" + title + ":" + (artist ?: "") + ":" +
                    (metadata.getString(MediaMetadata.METADATA_KEY_ALBUM) ?: "")
            )
        } catch (_: SecurityException) { null } catch (_: Exception) { null }
    }

    private fun showIsland() {
        if (!Settings.canDrawOverlays(this) || islandView != null) return
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(7), dp(5), dp(7), dp(5))
            background = GradientDrawable().apply {
                setColor(Color.BLACK)
                cornerRadius = dp(30).toFloat()
                setStroke(dp(1), Color.argb(45, 255, 255, 255))
            }
            elevation = dp(8).toFloat()
        }
        islandBackground = root.background as GradientDrawable

        val leftArea = FrameLayout(this)
        val cover = ImageView(this).apply {
            setBackgroundColor(Color.rgb(55, 55, 68))
            scaleType = ImageView.ScaleType.CENTER_CROP
            contentDescription = "Portada del álbum"
        }
        coverView = cover
        leftArea.addView(cover, FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER_VERTICAL or Gravity.RIGHT))
        val placeholder = TextView(this).apply {
            text = "♫"
            textSize = 20f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = GradientDrawable(GradientDrawable.Orientation.TL_BR,
                intArrayOf(Color.rgb(99, 73, 150), Color.rgb(35, 112, 120))).apply { cornerRadius = dp(9).toFloat() }
        }
        placeholderView = placeholder
        leftArea.addView(placeholder, FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER_VERTICAL or Gravity.RIGHT))
        root.addView(leftArea, LinearLayout.LayoutParams(dp(62), dp(38)))

        // Measure the actual camera cutout instead of assuming a fixed gap.
        val cutoutWidthPx = try {
            if (Build.VERSION.SDK_INT >= 30) {
                windowManager?.currentWindowMetrics?.windowInsets?.displayCutout?.boundingRects
                    ?.maxOfOrNull { it.width() } ?: 0
            } else 0
        } catch (_: Exception) { 0 }
        val centerGapDp = maxOf(30, (cutoutWidthPx / resources.displayMetrics.density).toInt() + 8)
        root.addView(View(this), LinearLayout.LayoutParams(dp(centerGapDp), dp(38)))

        val rightSlot = FrameLayout(this)
        val metadata = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val title = TextView(this).apply {
            text = "Buscando música…"
            setTextColor(Color.WHITE)
            textSize = 11f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.MARQUEE
            marqueeRepeatLimit = -1
            isSingleLine = true
            isSelected = true
        }
        titleView = title
        metadata.addView(title, LinearLayout.LayoutParams(dp(82), dp(17)))
        val artist = TextView(this).apply {
            text = " "
            setTextColor(Color.LTGRAY)
            textSize = 9f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        artistView = artist
        metadata.addView(artist, LinearLayout.LayoutParams(dp(82), dp(14)))
        rightSlot.addView(metadata, FrameLayout.LayoutParams(dp(82), dp(34), Gravity.CENTER_VERTICAL or Gravity.LEFT))

        val visualizer = MiniVisualizer(this)
        visualizerView = visualizer
        rightSlot.addView(visualizer, FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER))
        visualizer.visibility = View.INVISIBLE

        val close = TextView(this).apply {
            text = "×"
            textSize = 17f
            gravity = Gravity.CENTER
            setTextColor(Color.argb(190, 255, 255, 255))
            setOnClickListener { stopSelf() }
            contentDescription = "Cerrar isla"
        }
        rightSlot.addView(close, FrameLayout.LayoutParams(dp(18), dp(34), Gravity.RIGHT or Gravity.CENTER_VERTICAL))
        root.addView(rightSlot, LinearLayout.LayoutParams(dp(104), dp(38)))

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, dp(44),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = 0
            if (Build.VERSION.SDK_INT >= 30) {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                val bounds = windowManager?.currentWindowMetrics?.windowInsets?.displayCutout?.boundingRects.orEmpty()
                val cutout = bounds.maxByOrNull { it.width() }
                if (cutout != null) {
                    val screenCenter = resources.displayMetrics.widthPixels / 2
                    x = cutout.centerX() - screenCenter
                }
            } else if (Build.VERSION.SDK_INT >= 28) {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        try {
            windowManager?.addView(root, params)
            islandView = root
        } catch (_: Exception) { islandView = null }
    }


    private fun loadArtworkUri(uri: Uri): Bitmap? = try {
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
    } catch (_: Exception) { null }

    private fun downloadCover(imageUrl: String): Bitmap? {
        val connection = (URL(imageUrl).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8_000
            readTimeout = 8_000
        }
        return try { connection.inputStream.use { BitmapFactory.decodeStream(it) } }
        finally { connection.disconnect() }
    }

    private fun clearArtwork(fallbackTitle: String? = null) {
        coverView?.setImageDrawable(null)
        placeholderView?.visibility = View.VISIBLE
        islandBackground?.setColor(Color.BLACK)
        titleView?.text = fallbackTitle ?: "Now Playing"
    }

    private fun applyCover(bitmap: Bitmap) {
        coverView?.setImageBitmap(bitmap)
        placeholderView?.visibility = View.GONE
        val palette = Palette.from(bitmap).maximumColorCount(12).generate()
        val picked = palette.dominantSwatch?.rgb ?: palette.vibrantSwatch?.rgb ?: Color.rgb(48, 48, 58)
        val dark = Color.rgb(
            (Color.red(picked) * 0.36f).toInt(),
            (Color.green(picked) * 0.36f).toInt(),
            (Color.blue(picked) * 0.36f).toInt()
        )
        islandBackground?.setColor(dark)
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
        visualizerView?.setPlaying(false)
        islandView?.let { try { windowManager?.removeView(it) } catch (_: Exception) {} }
        islandView = null
        visualizerView = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_STOP = "com.aranita.nowplayingisland.STOP"
        private const val CHANNEL_ID = "nowplaying_island"
        private const val NOTIFICATION_ID = 93
        private const val POLL_INTERVAL_MS = 5_000L
    }
}
