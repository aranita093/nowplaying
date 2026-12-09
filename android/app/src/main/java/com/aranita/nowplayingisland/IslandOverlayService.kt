package com.aranita.nowplayingisland

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat

class IslandOverlayService : Service() {
    private var windowManager: WindowManager? = null
    private var islandView: LinearLayout? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        showIsland()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (Settings.canDrawOverlays(this) && islandView == null) showIsland()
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

        val cover = ImageView(this).apply {
            setBackgroundColor(Color.rgb(90, 75, 115))
            contentDescription = "Portada del álbum"
        }
        root.addView(cover, LinearLayout.LayoutParams(dp(30), dp(30)))

        val title = TextView(this).apply {
            text = "NowPlaying"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(9), 0, 0, 0)
        }
        root.addView(title, LinearLayout.LayoutParams(dp(118), dp(30)))

        val dot = TextView(this).apply {
            text = "♪"
            setTextColor(Color.rgb(205, 180, 255))
            textSize = 17f
            gravity = Gravity.CENTER
        }
        root.addView(dot, LinearLayout.LayoutParams(dp(22), dp(30)))

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            dp(44),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(7)
        }

        try {
            windowManager?.addView(root, params)
            islandView = root
        } catch (_: Exception) {
            islandView = null
        }
    }

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID, "NowPlaying Island", NotificationManager.IMPORTANCE_LOW
        ).apply { description = "Mantiene activa la mini barra de música." }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("NowPlaying Island está activa")
            .setContentText("La mini barra flotante está en pantalla.")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        islandView?.let { view -> try { windowManager?.removeView(view) } catch (_: Exception) {} }
        islandView = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "nowplaying_island"
        private const val NOTIFICATION_ID = 93
    }
}
