package com.example.bustrackerdriver

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

// Background location sender used after the driver taps "Start Sharing".
//
// Flow:
// 1. Read saved backend URL + token
// 2. Start foreground notification
// 3. Request GPS updates
// 4. Cache the most recent location
// 5. Send it to the backend on a timer
class LocationForegroundService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var fusedLocationClient: FusedLocationProviderClient
    private var locationCallback: LocationCallback? = null
    private var sendLoopJob: Job? = null
    private var latestLocation: Location? = null
    private var apiService: ApiService? = null
    private var authorizationHeader: String? = null
    private var lastSendAttemptAtMs = 0L
    private val isSendingLocation = AtomicBoolean(false)
    private val timeFormatter = SimpleDateFormat("hh:mm:ss a", Locale.getDefault())

    override fun onCreate() {
        super.onCreate()
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(this)
        createNotificationChannel()

        if (!ensureApiSession()) {
            updateStatus("Login first before sharing location.")
            stopSelf()
            return
        }

        try {
            startForeground(NOTIFICATION_ID, buildNotification("Sending live bus location"))
            updateStatus("Foreground service started. Waiting for GPS fix...")
            startSendLoop()
            requestImmediateLocation()
            startLocationUpdates()
        } catch (error: Exception) {
            updateStatus("Service startup failed: ${error.message ?: "Unknown error"}")
            stopSelf()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        super.onDestroy()
        locationCallback?.let { callback ->
            runCatching { fusedLocationClient.removeLocationUpdates(callback) }
        }
        sendLoopJob?.cancel()
        updateStatus("Location sharing stopped")
    }

    // Tries to send one GPS fix quickly so the passenger map updates without
    // waiting for the repeating location callback.
    private fun requestImmediateLocation() {
        if (!hasLocationPermission()) {
            return
        }

        try {
            fusedLocationClient.lastLocation
                .addOnSuccessListener { location ->
                    if (location != null) {
                        cacheLatestLocation(location, "Immediate GPS fix")
                        sendLocationToBackend(location)
                    }
                }

            val cancellationTokenSource = CancellationTokenSource()
            fusedLocationClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancellationTokenSource.token)
                .addOnSuccessListener { location ->
                    if (location != null) {
                        cacheLatestLocation(location, "GPS fix")
                        sendLocationToBackend(location)
                    }
                }
                .addOnFailureListener { error ->
                    updateStatus("GPS fetch failed: ${error.message ?: "Unknown error"}")
                }
        } catch (error: Exception) {
            updateStatus("Immediate GPS request failed: ${error.message ?: "Unknown error"}")
        }
    }

    // Keeps refreshing the latest GPS position in memory.
    private fun startLocationUpdates() {
        if (!hasLocationPermission()) {
            updateStatus("Location permission missing. Open app permissions and allow location.")
            stopSelf()
            return
        }

        val request = LocationRequest.Builder(
            Priority.PRIORITY_HIGH_ACCURACY,
            LOCATION_UPDATE_INTERVAL_MS
        )
            .setMinUpdateIntervalMillis(MIN_LOCATION_UPDATE_INTERVAL_MS)
            .setMaxUpdateDelayMillis(LOCATION_UPDATE_INTERVAL_MS)
            .build()

        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                val location = result.lastLocation ?: return
                cacheLatestLocation(location, "GPS fix")
            }
        }

        locationCallback = callback

        try {
            fusedLocationClient.requestLocationUpdates(
                request,
                callback,
                mainLooper
            )
        } catch (error: SecurityException) {
            updateStatus("Location permission missing. Open app permissions and allow location.")
            stopSelf()
        } catch (error: Exception) {
            updateStatus("GPS startup failed: ${error.message ?: "Unknown error"}")
            stopSelf()
        }
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }

    // Sends the most recent cached location every SEND_INTERVAL_MS.
    private fun startSendLoop() {
        if (sendLoopJob?.isActive == true) {
            return
        }

        sendLoopJob = serviceScope.launch {
            while (isActive) {
                latestLocation?.let { location ->
                    sendLocationToBackend(location)
                }
                delay(SEND_INTERVAL_MS)
            }
        }
    }

    // Rebuilds the API client from saved preferences when the service starts.
    private fun ensureApiSession(): Boolean {
        if (apiService != null && !authorizationHeader.isNullOrBlank()) {
            return true
        }

        val prefs = getSharedPreferences("driver-app", Context.MODE_PRIVATE)
        val baseUrl = prefs.getString(MainActivity.KEY_BASE_URL, null)
        val token = prefs.getString(MainActivity.KEY_TOKEN, null)

        if (baseUrl.isNullOrBlank() || token.isNullOrBlank()) {
            return false
        }

        apiService = ApiService.create(baseUrl)
        authorizationHeader = "Bearer $token"
        return true
    }

    private fun cacheLatestLocation(location: Location, prefix: String) {
        latestLocation = Location(location)
        updateStatus(
            "$prefix ${formatNow()}: ${location.latitude.formatCoord()}, ${location.longitude.formatCoord()}"
        )
    }

    // Pushes one GPS sample to the PHP backend and updates the status text
    // shown both in the app and in the foreground notification state flow.
    private fun sendLocationToBackend(location: Location) {
        if (!ensureApiSession()) {
            updateStatus("Login expired. Sign in again before sharing location.")
            stopSelf()
            return
        }

        val now = System.currentTimeMillis()
        if (now - lastSendAttemptAtMs < SEND_INTERVAL_MS || !isSendingLocation.compareAndSet(false, true)) {
            return
        }

        lastSendAttemptAtMs = now
        val api = apiService ?: run {
            isSendingLocation.set(false)
            return
        }
        val authHeader = authorizationHeader ?: run {
            isSendingLocation.set(false)
            return
        }

        serviceScope.launch {
            try {
                api.sendLocation(
                    authorization = authHeader,
                    request = LocationRequestBody(
                        latitude = location.latitude,
                        longitude = location.longitude,
                        speed = location.speed.toDouble() * 3.6,
                        heading = location.bearing.toDouble()
                    )
                )
                updateStatus(
                    "Last location sent ${formatNow()}: ${location.latitude.formatCoord()}, ${location.longitude.formatCoord()}"
                )
            } catch (error: Exception) {
                updateStatus("Send failed ${formatNow()}: ${error.message ?: "Unknown error"}")
            } finally {
                isSendingLocation.set(false)
            }
        }
    }

    private fun updateStatus(message: String) {
        getSharedPreferences("driver-app", Context.MODE_PRIVATE)
            .edit()
            .putString(MainActivity.KEY_LAST_STATUS, message)
            .apply()

        sendBroadcast(
            Intent(MainActivity.ACTION_STATUS_UPDATE).putExtra(MainActivity.EXTRA_STATUS, message)
        )
    }

    private fun formatNow(): String = timeFormatter.format(Date())

    private fun Double.formatCoord(): String = String.format(Locale.US, "%.5f", this)

    private fun buildNotification(content: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Bus Tracker Driver")
            .setContentText(content)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Driver location sharing",
                NotificationManager.IMPORTANCE_LOW
            )
            manager.createNotificationChannel(channel)
        }
    }

    companion object {
        private const val CHANNEL_ID = "driver_location_channel"
        private const val NOTIFICATION_ID = 101
        private const val LOCATION_UPDATE_INTERVAL_MS = 1000L
        private const val MIN_LOCATION_UPDATE_INTERVAL_MS = 1000L
        private const val SEND_INTERVAL_MS = 1000L
    }
}
