package com.example.bustrackerdriver

data class LoginRequest(
    val busCode: String,
    val pin: String
)

data class LoginResponse(
    val token: String,
    val bus: BusInfo
)

data class BusInfo(
    val id: Int,
    val busCode: String,
    val routeName: String
)

data class LocationRequestBody(
    val latitude: Double,
    val longitude: Double,
    val speed: Double,
    val heading: Double
)
