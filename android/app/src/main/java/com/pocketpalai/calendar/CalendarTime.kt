package com.pocketpal.calendar

import java.time.Instant
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeParseException

object CalendarTime {

    private fun resolveZone(timezone: String?): ZoneId {
        return if (timezone.isNullOrBlank()) {
            ZoneId.systemDefault()
        } else {
            ZoneId.of(timezone)
        }
    }

    fun toMillis(
        dateTime: String,
        timezone: String? = null
    ): Long {

        // Explicitly offset timestamps keep their original instant.
        // Examples:
        // 2026-12-22T21:00:00-06:00
        // 2026-12-23T03:00:00Z
        try {
            return OffsetDateTime.parse(dateTime)
                .toInstant()
                .toEpochMilli()
        } catch (_: DateTimeParseException) {
            // Continue with local datetime parsing.
        }

        // Local times are resolved using Android's timezone database.
        val local = LocalDateTime.parse(dateTime)
        val zone = resolveZone(timezone)

        val validOffsets = zone.rules.getValidOffsets(local)

        // Reject nonexistent or ambiguous wall-clock times.
        // Never silently move an appointment across a DST transition.
        require(validOffsets.size == 1) {
            "Ambiguous or nonexistent local time in ${zone.id}: $dateTime"
        }

        return local.toInstant(
            validOffsets.single()
        ).toEpochMilli()
    }

    fun getDeviceTimezone(): String {
        return ZoneId.systemDefault().id
    }

    fun formatLocal(
        millis: Long,
        timezone: String? = null
    ): String {

        val zone = resolveZone(timezone)

        return Instant.ofEpochMilli(millis)
            .atZone(zone)
            .toString()
    }
}
