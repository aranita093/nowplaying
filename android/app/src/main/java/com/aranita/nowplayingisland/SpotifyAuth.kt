package com.aranita.nowplayingisland

import android.content.Context
import android.net.Uri
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom

data class NowPlayingTrack(val title: String, val artist: String?, val imageUrl: String?, val isPlaying: Boolean)

class SpotifyAuth(context: Context) {
    private val prefs = context.getSharedPreferences("spotify_auth", Context.MODE_PRIVATE)

    fun authorizationUri(): Uri {
        val verifier = randomUrlSafe(64)
        val state = randomUrlSafe(24)
        prefs.edit().putString("pkce_verifier", verifier).putString("oauth_state", state).apply()
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
        val challenge = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        return Uri.parse("https://accounts.spotify.com/authorize").buildUpon()
            .appendQueryParameter("client_id", CLIENT_ID)
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("redirect_uri", REDIRECT_URI)
            .appendQueryParameter("code_challenge_method", "S256")
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("scope", "user-read-playback-state")
            .appendQueryParameter("state", state)
            .build()
    }

    @Synchronized
    fun completeAuthorization(code: String, returnedState: String?): Boolean {
        val expectedState = prefs.getString("oauth_state", null)
        val verifier = prefs.getString("pkce_verifier", null)
        prefs.edit().remove("oauth_state").remove("pkce_verifier").apply()
        if (expectedState.isNullOrBlank() || returnedState != expectedState || verifier.isNullOrBlank()) return false
        val response = postForm("https://accounts.spotify.com/api/token", form(
            "client_id" to CLIENT_ID, "grant_type" to "authorization_code", "code" to code,
            "redirect_uri" to REDIRECT_URI, "code_verifier" to verifier
        ))
        saveTokenResponse(response)
        return true
    }

    fun isConnected(): Boolean = !prefs.getString("refresh_token", null).isNullOrBlank()

    @Synchronized
    fun accessToken(forceRefresh: Boolean = false): String? {
        val current = prefs.getString("access_token", null)
        val expiry = prefs.getLong("expires_at", 0L)
        if (!forceRefresh && !current.isNullOrBlank() && System.currentTimeMillis() < expiry - 60_000L) return current
        val refresh = prefs.getString("refresh_token", null) ?: return null
        val response = postForm("https://accounts.spotify.com/api/token", form(
            "client_id" to CLIENT_ID, "grant_type" to "refresh_token", "refresh_token" to refresh
        ))
        saveTokenResponse(response)
        return prefs.getString("access_token", null)
    }

    fun currentlyPlaying(): NowPlayingTrack? {
        var token = accessToken() ?: return null
        var response = getPlayback(token)
        if (response.first == 401) {
            token = accessToken(forceRefresh = true) ?: return null
            response = getPlayback(token)
        }
        if (response.first == 204 || response.first == 404) return null
        if (response.first !in 200..299) throw IllegalStateException("Spotify API error " + response.first)
        val json = JSONObject(response.second)
        val item = json.optJSONObject("item") ?: return null
        val album = item.optJSONObject("album")
        val images = album?.optJSONArray("images") ?: item.optJSONArray("images")
        val imageUrl = if (images != null && images.length() > 0)
            images.optJSONObject(0)?.optString("url")?.takeIf { it.startsWith("https://") } else null
        val artists = item.optJSONArray("artists")
        val artist = if (artists != null) (0 until artists.length()).mapNotNull { artists.optJSONObject(it)?.optString("name") }.filter { it.isNotBlank() }.joinToString(", ") else null
        return NowPlayingTrack(item.optString("name", "Spotify"), artist, imageUrl, json.optBoolean("is_playing", false))
    }

    private fun getPlayback(token: String): Pair<Int, String> {
        val connection = (URL("https://api.spotify.com/v1/me/player/currently-playing?additional_types=episode")
            .openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Authorization", "Bearer " + token)
        }
        return try {
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            status to (stream?.bufferedReader()?.use { it.readText() } ?: "")
        } finally { connection.disconnect() }
    }

    private fun postForm(endpoint: String, body: String): JSONObject {
        val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10_000
            readTimeout = 10_000
            doOutput = true
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
        }
        return try {
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (status !in 200..299) throw IllegalStateException("Spotify auth error " + status + ": " + text)
            JSONObject(text)
        } finally { connection.disconnect() }
    }

    private fun saveTokenResponse(json: JSONObject) {
        val access = json.optString("access_token", "")
        if (access.isBlank()) throw IllegalStateException("Spotify no devolvió access_token")
        val expiresIn = json.optLong("expires_in", 3600L)
        val editor = prefs.edit().putString("access_token", access)
            .putLong("expires_at", System.currentTimeMillis() + expiresIn * 1000L)
        json.optString("refresh_token").takeIf { it.isNotBlank() }?.let { editor.putString("refresh_token", it) }
        editor.apply()
    }

    private fun randomUrlSafe(length: Int): String {
        val bytes = ByteArray(length)
        SecureRandom().nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun form(vararg values: Pair<String, String>): String = values.joinToString("&") { (key, value) ->
        URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8")
    }

    companion object {
        private const val CLIENT_ID = "e4308567253f49c9911df7548a5bd134"
        const val REDIRECT_URI = "nowplayingisland://callback"
    }
}