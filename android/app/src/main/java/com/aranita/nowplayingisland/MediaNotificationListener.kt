package com.aranita.nowplayingisland

import android.service.notification.NotificationListenerService

/**
 * Declares the notification-listener access Android uses to authorize reads
 * of other apps' active MediaSession metadata. No notification contents are
 * stored or forwarded by this service.
 */
class MediaNotificationListener : NotificationListenerService()