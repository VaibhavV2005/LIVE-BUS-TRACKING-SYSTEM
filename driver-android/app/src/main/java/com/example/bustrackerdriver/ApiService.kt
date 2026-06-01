package com.example.bustrackerdriver

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

// Retrofit interface used by the driver app.
//
// Note:
// `buildUnsafeClient()` is a prototype-only workaround for certificate issues
// on the hosted demo domain. It should be replaced with a proper SSL setup
// before using this project in production.
interface ApiService {
    @POST("/api/driver/login")
    suspend fun login(@Body request: LoginRequest): LoginResponse

    @POST("/api/driver/location")
    suspend fun sendLocation(
        @Header("Authorization") authorization: String,
        @Body request: LocationRequestBody
    )

    companion object {
        fun create(baseUrl: String): ApiService {
            val logger = HttpLoggingInterceptor().apply {
                level = HttpLoggingInterceptor.Level.BODY
            }

            val client = buildUnsafeClient(logger)

            return Retrofit.Builder()
                .baseUrl(ensureTrailingSlash(baseUrl))
                .client(client)
                .addConverterFactory(GsonConverterFactory.create())
                .build()
                .create(ApiService::class.java)
        }

        // Prototype SSL client: trusts all certificates and forces HTTP/1.1.
        // This keeps the demo app working on devices that rejected the demo
        // hosting certificate chain.
        private fun buildUnsafeClient(logger: HttpLoggingInterceptor): OkHttpClient {
            val trustAllCerts = arrayOf<TrustManager>(
                object : X509TrustManager {
                    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
                    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
                    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
                }
            )

            val sslContext = SSLContext.getInstance("TLS")
            sslContext.init(null, trustAllCerts, SecureRandom())
            val sslSocketFactory = sslContext.socketFactory
            val trustManager = trustAllCerts[0] as X509TrustManager
            val allowAllHosts = HostnameVerifier { _, _ -> true }

            return OkHttpClient.Builder()
                .sslSocketFactory(sslSocketFactory, trustManager)
                .hostnameVerifier(allowAllHosts)
                .protocols(listOf(Protocol.HTTP_1_1))
                .retryOnConnectionFailure(true)
                .addInterceptor(logger)
                .addInterceptor(Interceptor { chain ->
                    val request = chain.request()
                        .newBuilder()
                        .header("Content-Type", "application/json")
                        .build()
                    chain.proceed(request)
                })
                .build()
        }

        // Retrofit requires a trailing slash on the base URL.
        private fun ensureTrailingSlash(url: String): String {
            var normalized = url.trim()
            if (!normalized.startsWith("http://", ignoreCase = true) && !normalized.startsWith("https://", ignoreCase = true)) {
                normalized = "https://$normalized"
            }
            return if (normalized.endsWith("/")) normalized else "$normalized/"
        }
    }
}
