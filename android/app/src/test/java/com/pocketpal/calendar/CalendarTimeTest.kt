package com.pocketpal.calendar

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

import java.time.Instant
import java.time.DateTimeException

class CalendarTimeTest {

    @Test
    fun utcConversion() {

        val actual = CalendarTime.toMillis(
            "2026-12-22T21:00:00",
            "UTC"
        )

        val expected = Instant.parse(
            "2026-12-22T21:00:00Z"
        ).toEpochMilli()

        assertEquals(expected, actual)
    }

    @Test
    fun explicitOffsetIsPreserved() {

        val actual = CalendarTime.toMillis(
            "2026-12-22T21:00:00-06:00"
        )

        val expected = Instant.parse(
            "2026-12-23T03:00:00Z"
        ).toEpochMilli()

        assertEquals(expected, actual)
    }

    @Test
    fun torontoConversion() {

        val actual = CalendarTime.toMillis(
            "2026-12-22T21:00:00",
            "America/Toronto"
        )

        val expected = Instant.parse(
            "2026-12-23T02:00:00Z"
        ).toEpochMilli()

        assertEquals(expected, actual)
    }

    @Test
    fun invalidTimezoneFails() {

        assertThrows(
            DateTimeException::class.java
        ) {
            CalendarTime.toMillis(
                "2026-12-22T21:00:00",
                "Not/A_Timezone"
            )
        }
    }

    @Test
    fun calgaryPermanentTime() {

        val actual = CalendarTime.toMillis(
            "2026-12-22T21:00:00",
            "America/Edmonton"
        )

        val expected = Instant.parse(
            "2026-12-23T03:00:00Z"
        ).toEpochMilli()

        assertEquals(expected, actual)
    }
}
