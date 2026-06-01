package com.example.bustrackerdriver

import android.Manifest
import android.content.res.ColorStateList
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.example.bustrackerdriver.databinding.ActivityMainBinding
import kotlinx.coroutines.launch
import retrofit2.HttpException

// Main driver screen.
//
// Responsibilities:
// - read and save backend URL / bus credentials
// - perform driver login
// - request permissions before location sharing
// - start / stop the foreground location service
// - keep the status text in sync with the background service
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private var isDarkMode = true
    private var receiverRegistered = false
    private val statusRefreshHandler = Handler(Looper.getMainLooper())
    private val statusRefreshRunnable = object : Runnable {
        override fun run() {
            val latestStatus = getSharedPreferences("driver-app", Context.MODE_PRIVATE)
                .getString(KEY_LAST_STATUS, getString(R.string.status_idle))
            if (!latestStatus.isNullOrBlank()) {
                binding.statusText.text = latestStatus
            }
            statusRefreshHandler.postDelayed(this, 1500L)
        }
    }

    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val status = intent?.getStringExtra(EXTRA_STATUS)
            if (!status.isNullOrBlank()) {
                binding.statusText.text = status
            }
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { permissions ->
        val locationGranted = permissions[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            permissions[Manifest.permission.ACCESS_COARSE_LOCATION] == true ||
            hasLocationPermission()

        if (!locationGranted) {
            toast("Location permission is required")
            binding.statusText.text = "Location permission is required before sharing"
            return@registerForActivityResult
        }

        startLocationServiceSafely()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        val prefs = getSharedPreferences("driver-app", Context.MODE_PRIVATE)
        binding.backendUrlInput.setText(prefs.getString(KEY_BASE_URL, DEFAULT_BASE_URL))
        binding.busCodeInput.setText(prefs.getString(KEY_BUS_CODE, "DEMO-101"))
        binding.pinInput.setText(prefs.getString(KEY_PIN, "1234"))
        binding.statusText.text = prefs.getString(KEY_LAST_STATUS, getString(R.string.status_idle))
        applyTheme(prefs.getString(KEY_THEME_MODE, "dark") ?: "dark")

        binding.loginButton.setOnClickListener {
            login()
        }

        binding.startButton.setOnClickListener {
            requestPermissionsAndMaybeStart()
        }

        binding.stopButton.setOnClickListener {
            stopService(Intent(this, LocationForegroundService::class.java))
            updateStatus(getString(R.string.status_stopped))
        }

        binding.themeToggleButton.setOnClickListener {
            val nextTheme = if (isDarkMode) "light" else "dark"
            getSharedPreferences("driver-app", Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_THEME_MODE, nextTheme)
                .apply()
            applyTheme(nextTheme)
        }
    }

    override fun onStart() {
        super.onStart()
        if (!receiverRegistered) {
            val filter = IntentFilter(ACTION_STATUS_UPDATE)
            ContextCompat.registerReceiver(this, statusReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
            receiverRegistered = true
        }
        statusRefreshHandler.post(statusRefreshRunnable)
    }

    override fun onStop() {
        super.onStop()
        if (receiverRegistered) {
            unregisterReceiver(statusReceiver)
            receiverRegistered = false
        }
        statusRefreshHandler.removeCallbacks(statusRefreshRunnable)
    }

    private fun login() {
        val rawBaseUrl = binding.backendUrlInput.text.toString().trim()
        val baseUrl = normalizeBaseUrl(rawBaseUrl)
        val busCode = binding.busCodeInput.text.toString().trim()
        val pin = binding.pinInput.text.toString().trim()

        if (baseUrl.isBlank() || busCode.isBlank() || pin.isBlank()) {
            toast("Backend URL, bus code and PIN are required")
            return
        }

        binding.backendUrlInput.setText(baseUrl)
        binding.statusText.text = getString(R.string.status_logging_in)

        lifecycleScope.launch {
            try {
                val api = ApiService.create(baseUrl)
                val response = api.login(LoginRequest(busCode = busCode, pin = pin))

                getSharedPreferences("driver-app", Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_BASE_URL, baseUrl)
                    .putString(KEY_BUS_CODE, busCode)
                    .putString(KEY_PIN, pin)
                    .putString(KEY_TOKEN, response.token)
                    .apply()

                updateStatus("Logged in: ${response.bus.routeName}")
                toast("Login successful")
            } catch (error: Exception) {
                val message = buildLoginErrorMessage(error)
                updateStatus(message)
                toast(message)
            }
        }
    }

    private fun buildLoginErrorMessage(error: Exception): String {
        if (error is HttpException) {
            val backendBody = try {
                error.response()?.errorBody()?.string()
            } catch (_: Exception) {
                null
            }?.takeIf { it.isNotBlank() }

            return if (backendBody != null) {
                "Login failed: HTTP ${error.code()} $backendBody"
            } else {
                "Login failed: HTTP ${error.code()}"
            }
        }

        return "Login failed: ${error.message ?: "Unknown error"}"
    }

    private fun requestPermissionsAndMaybeStart() {
        val missingPermissions = buildList {
            if (!hasLocationPermission()) {
                add(Manifest.permission.ACCESS_FINE_LOCATION)
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        if (missingPermissions.isEmpty()) {
            startLocationServiceSafely()
        } else {
            permissionLauncher.launch(missingPermissions.toTypedArray())
        }
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
    }

    private fun startLocationServiceSafely() {
        val prefs = getSharedPreferences("driver-app", Context.MODE_PRIVATE)
        val token = prefs.getString(KEY_TOKEN, null)

        if (token.isNullOrBlank()) {
            toast("Login first before sharing location")
            return
        }

        try {
            val intent = Intent(this, LocationForegroundService::class.java)
            ContextCompat.startForegroundService(this, intent)
            updateStatus(getString(R.string.status_sharing))
        } catch (error: Exception) {
            updateStatus("Could not start location service: ${error.message ?: "Unknown error"}")
            toast("Could not start location service")
        }
    }

    private fun normalizeBaseUrl(input: String): String {
        var value = input.trim()
        if (value.isBlank()) return value

        if (!value.startsWith("http://", ignoreCase = true) && !value.startsWith("https://", ignoreCase = true)) {
            value = "https://$value"
        }

        return value.trimEnd('/')
    }

    // Applies the saved app theme to every major UI block in the driver screen.
    private fun applyTheme(theme: String) {
        isDarkMode = theme != "light"

        val backgroundRes = if (isDarkMode) R.drawable.bg_app_gradient else R.drawable.bg_app_gradient_light
        val cardRes = if (isDarkMode) R.drawable.bg_glass_card else R.drawable.bg_glass_card_light
        val inputRes = if (isDarkMode) R.drawable.bg_driver_input else R.drawable.bg_driver_input_light
        val chipRes = if (isDarkMode) R.drawable.bg_status_chip else R.drawable.bg_status_chip_light
        val neutralButtonRes = if (isDarkMode) R.drawable.bg_driver_secondary else R.drawable.bg_driver_secondary_light

        val primaryText = Color.parseColor(if (isDarkMode) "#F4F8FF" else "#14233B")
        val secondaryText = Color.parseColor(if (isDarkMode) "#9DB2CB" else "#5B6B7C")
        val labelText = Color.parseColor(if (isDarkMode) "#7F95AF" else "#6A7D92")
        val chipText = Color.parseColor(if (isDarkMode) "#75F5B1" else "#15803D")
        val iconTint = Color.parseColor(if (isDarkMode) "#FFFFFF" else "#14233B")
        val barColor = Color.parseColor(if (isDarkMode) "#07111F" else "#F8FBFF")

        binding.rootScroll.setBackgroundResource(backgroundRes)
        binding.speedCard.setBackgroundResource(cardRes)
        binding.routeCard.setBackgroundResource(cardRes)
        binding.connectionCard.setBackgroundResource(cardRes)
        binding.tripControlsCard.setBackgroundResource(cardRes)
        binding.backendUrlInput.setBackgroundResource(inputRes)
        binding.busCodeInput.setBackgroundResource(inputRes)
        binding.pinInput.setBackgroundResource(inputRes)
        binding.statusText.setBackgroundResource(inputRes)
        binding.gpsStatusChip.setBackgroundResource(chipRes)
        binding.themeToggleButton.setBackgroundResource(neutralButtonRes)
        binding.stopButton.setBackgroundResource(neutralButtonRes)

        binding.headerTitle.setTextColor(primaryText)
        binding.headerSubtitle.setTextColor(secondaryText)
        binding.speedLabel.setTextColor(labelText)
        binding.speedValue.setTextColor(primaryText)
        binding.routeLabel.setTextColor(labelText)
        binding.routeValue.setTextColor(primaryText)
        binding.connectionTitle.setTextColor(primaryText)
        binding.connectionSubtitle.setTextColor(secondaryText)
        binding.tripControlsTitle.setTextColor(primaryText)
        binding.backendUrlInput.setTextColor(primaryText)
        binding.backendUrlInput.setHintTextColor(labelText)
        binding.busCodeInput.setTextColor(primaryText)
        binding.busCodeInput.setHintTextColor(labelText)
        binding.pinInput.setTextColor(primaryText)
        binding.pinInput.setHintTextColor(labelText)
        binding.statusText.setTextColor(primaryText)
        binding.gpsStatusChip.setTextColor(chipText)
        binding.themeToggleButton.setTextColor(primaryText)
        binding.stopButton.setTextColor(primaryText)
        binding.appLogoView.imageTintList = ColorStateList.valueOf(iconTint)

        binding.themeToggleButton.text = if (isDarkMode) "Light Mode" else "Dark Mode"

        window.statusBarColor = barColor
        window.navigationBarColor = barColor
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !isDarkMode
            isAppearanceLightNavigationBars = !isDarkMode
        }
    }

    private fun updateStatus(message: String) {
        binding.statusText.text = message
        getSharedPreferences("driver-app", Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_LAST_STATUS, message)
            .apply()
    }

    private fun toast(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }

    companion object {
        const val KEY_BASE_URL = "base_url"
        private const val DEFAULT_BASE_URL = "https://gray-yak-445945.hostingersite.com"
        const val KEY_BUS_CODE = "bus_code"
        const val KEY_PIN = "pin"
        const val KEY_TOKEN = "token"
        const val KEY_LAST_STATUS = "last_status"
        private const val KEY_THEME_MODE = "theme_mode"
        const val ACTION_STATUS_UPDATE = "com.example.bustrackerdriver.STATUS_UPDATE"
        const val EXTRA_STATUS = "status"
    }
}
