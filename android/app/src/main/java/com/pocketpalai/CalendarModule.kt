package com.pocketpal

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.provider.CalendarContract
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.specs.NativeCalendarModuleSpec
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.TimeZone
import java.util.concurrent.Executors

@ReactModule(name = NativeCalendarModuleSpec.NAME)
class CalendarModule(private val context: ReactApplicationContext) : NativeCalendarModuleSpec(context) {
  private val executor = Executors.newSingleThreadExecutor()
  override fun getName(): String = NativeCalendarModuleSpec.NAME

  private fun hasReadPermission(): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) ==
      PackageManager.PERMISSION_GRANTED

  private fun validRange(startMillis: Double, endMillis: Double, maxDays: Double): Boolean =
    startMillis.isFinite() && endMillis.isFinite() && endMillis > startMillis &&
      endMillis - startMillis <= maxDays * 24 * 60 * 60 * 1000

  // Shared Instances query for getEvents/searchEvents. Returns null when the
  // provider query itself fails. At most [limit] rows are materialised.
  private fun queryInstances(
    startMillis: Double,
    endMillis: Double,
    selection: String?,
    selectionArgs: Array<String>?,
    limit: Int
  ): JSONArray? {
    val uri = CalendarContract.Instances.CONTENT_URI.buildUpon()
    ContentUris.appendId(uri, startMillis.toLong())
    ContentUris.appendId(uri, endMillis.toLong())
    val columns = arrayOf(
      CalendarContract.Instances.EVENT_ID,
      CalendarContract.Instances.CALENDAR_ID,
      CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
      CalendarContract.Instances.TITLE,
      CalendarContract.Instances.BEGIN,
      CalendarContract.Instances.END,
      CalendarContract.Instances.EVENT_LOCATION,
      CalendarContract.Instances.ALL_DAY,
      CalendarContract.Instances.AVAILABILITY,
      CalendarContract.Instances.RRULE
    )
    val rows = JSONArray()
    context.contentResolver.query(uri.build(), columns, selection, selectionArgs,
      "${CalendarContract.Instances.BEGIN} ASC")?.use { cursor ->
      val idx = columns.map { cursor.getColumnIndex(it) }
      fun text(n: Int): String = if (idx[n] < 0 || cursor.isNull(idx[n])) "" else cursor.getString(idx[n])
      fun number(n: Int): Long = if (idx[n] < 0 || cursor.isNull(idx[n])) 0 else cursor.getLong(idx[n])
      while (cursor.moveToNext() && rows.length() < limit) {
        val availability = when (number(8).toInt()) {
          CalendarContract.Events.AVAILABILITY_FREE -> "free"
          CalendarContract.Events.AVAILABILITY_TENTATIVE -> "tentative"
          else -> "busy"
        }
        rows.put(JSONObject().apply {
          put("id", text(0))
          put("calendarId", text(1))
          put("calendarName", text(2))
          put("title", text(3))
          put("start", Instant.ofEpochMilli(number(4)).toString())
          put("end", Instant.ofEpochMilli(number(5)).toString())
          put("location", text(6))
          put("allDay", number(7) != 0L)
          put("availability", availability)
          put("recurring", text(9).isNotEmpty())
        })
      }
    } ?: return null
    return rows
  }

  override fun getEvents(startMillis: Double, endMillis: Double, promise: Promise) {
    // 90 days: get_events and search_events may ask for up to 90 (JS caps each operation).
    if (!validRange(startMillis, endMillis, 90.0)) {
      promise.reject("INVALID_RANGE", "Requested range must be 0-90 days")
      return
    }
    if (!hasReadPermission()) {
      promise.reject("PERMISSION_DENIED", "Calendar read permission not granted")
      return
    }
    executor.execute {
      try {
        val rows = queryInstances(startMillis, endMillis, null, null, 500)
        if (rows == null) {
          promise.reject("NO_CALENDAR_PROVIDER", "Unable to query Android Calendar Provider")
          return@execute
        }
        promise.resolve(rows.toString())
      } catch (error: Exception) {
        promise.reject("CALENDAR_QUERY_FAILED", error.message, error)
      }
    }
  }

  override fun searchEvents(query: String, startMillis: Double, endMillis: Double, promise: Promise) {
    if (query.isBlank() || query.length > 100 || !validRange(startMillis, endMillis, 90.0)) {
      promise.reject("INVALID_SEARCH", "Query must be 1-100 characters and range 0-90 days")
      return
    }
    if (!hasReadPermission()) {
      promise.reject("PERMISSION_DENIED", "Calendar read permission not granted")
      return
    }
    executor.execute {
      try {
        // Escape LIKE wildcards so the query is a literal substring.
        val escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        val pattern = "%$escaped%"
        val selection =
          "(${CalendarContract.Instances.TITLE} LIKE ? ESCAPE '\\' OR " +
            "${CalendarContract.Instances.EVENT_LOCATION} LIKE ? ESCAPE '\\')"
        // Fetch one row past the cap so truncation is reported, never silent.
        var rows = queryInstances(startMillis, endMillis, selection, arrayOf(pattern, pattern), 51)
        if (rows == null) {
          // Some providers reject selection on Instances; fall back to a
          // range query filtered here, still capped with a truncation flag.
          val all = queryInstances(startMillis, endMillis, null, null, 5000)
          if (all == null) {
            promise.reject("NO_CALENDAR_PROVIDER", "Unable to query Android Calendar Provider")
            return@execute
          }
          rows = JSONArray()
          val needle = query.lowercase()
          for (i in 0 until all.length()) {
            val row = all.getJSONObject(i)
            if (row.optString("title").lowercase().contains(needle) ||
              row.optString("location").lowercase().contains(needle)) {
              rows.put(row)
              if (rows.length() >= 51) break
            }
          }
        }
        val truncated = rows.length() > 50
        val events = JSONArray()
        for (i in 0 until minOf(rows.length(), 50)) {
          events.put(rows.getJSONObject(i))
        }
        promise.resolve(JSONObject().apply {
          put("truncated", truncated)
          put("events", events)
        }.toString())
      } catch (error: Exception) {
        promise.reject("CALENDAR_QUERY_FAILED", error.message, error)
      }
    }
  }

  override fun listCalendars(promise: Promise) {
    if (!hasReadPermission()) {
      promise.reject("PERMISSION_DENIED", "Calendar read permission not granted")
      return
    }
    executor.execute {
      try {
        // Account type only (com.google / LOCAL / Samsung ...): helps tell
        // whose calendar this is. Deliberately no account name/email.
        val columns = arrayOf(
          CalendarContract.Calendars._ID,
          CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
          CalendarContract.Calendars.VISIBLE,
          CalendarContract.Calendars.IS_PRIMARY,
          CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
          CalendarContract.Calendars.ACCOUNT_TYPE
        )
        val rows = JSONArray()
        context.contentResolver.query(
          CalendarContract.Calendars.CONTENT_URI, columns, null, null,
          "${CalendarContract.Calendars.CALENDAR_DISPLAY_NAME} ASC"
        )?.use { cursor: Cursor ->
          val idx = columns.map { cursor.getColumnIndex(it) }
          fun text(n: Int): String = if (idx[n] < 0 || cursor.isNull(idx[n])) "" else cursor.getString(idx[n])
          fun number(n: Int): Long = if (idx[n] < 0 || cursor.isNull(idx[n])) 0 else cursor.getLong(idx[n])
          while (cursor.moveToNext() && rows.length() < 100) {
            rows.put(JSONObject().apply {
              put("id", text(0))
              put("name", text(1))
              put("visible", number(2) != 0L)
              put("primary", number(3) != 0L)
              put("accessLevel", number(4).toInt())
              put("accountType", text(5))
            })
          }
        } ?: run {
          promise.reject("NO_CALENDAR_PROVIDER", "Unable to query Android Calendar Provider")
          return@execute
        }
        promise.resolve(rows.toString())
      } catch (error: Exception) {
        promise.reject("CALENDAR_QUERY_FAILED", error.message, error)
      }
    }
  }

  override fun getEventById(eventId: String, promise: Promise) {
    if (!eventId.matches(Regex("\\d{1,20}"))) {
      promise.reject("INVALID_EVENT", "Invalid event id")
      return
    }
    if (!hasReadPermission()) {
      promise.reject("PERMISSION_DENIED", "Calendar read permission not granted")
      return
    }
    executor.execute {
      try {
        val columns = arrayOf(
          CalendarContract.Events._ID,
          CalendarContract.Events.CALENDAR_ID,
          CalendarContract.Events.TITLE,
          CalendarContract.Events.DTSTART,
          CalendarContract.Events.DTEND,
          CalendarContract.Events.RRULE
        )
        var result = ""
        context.contentResolver.query(
          ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId.toLong()),
          columns, null, null, null
        )?.use { cursor ->
          if (cursor.moveToFirst()) {
            val idx = columns.map { cursor.getColumnIndex(it) }
            fun text(n: Int): String = if (idx[n] < 0 || cursor.isNull(idx[n])) "" else cursor.getString(idx[n])
            fun number(n: Int): Long = if (idx[n] < 0 || cursor.isNull(idx[n])) 0 else cursor.getLong(idx[n])
            result = JSONObject().apply {
              put("id", text(0))
              put("calendarId", text(1))
              put("title", text(2))
              put("start", Instant.ofEpochMilli(number(3)).toString())
              put("end", Instant.ofEpochMilli(number(4)).toString())
              put("recurring", text(5).isNotEmpty())
            }.toString()
          }
        }
        // Empty string = event no longer exists (JS turns this into a
        // "search again" error, not a native rejection).
        promise.resolve(result)
      } catch (error: Exception) {
        promise.reject("CALENDAR_QUERY_FAILED", error.message, error)
      }
    }
  }

  override fun openEventEditor(
    title: String, startMillis: Double, endMillis: Double, location: String,
    description: String, allDay: Boolean, promise: Promise
  ) {
    if (title.isBlank() || title.length > 200 || location.length > 500 ||
      description.length > 2000 ||
      !startMillis.isFinite() || !endMillis.isFinite() || endMillis <= startMillis) {
      promise.reject("INVALID_EVENT", "Invalid event fields")
      return
    }
    try {
      val intent = Intent(Intent.ACTION_INSERT).apply {
        data = CalendarContract.Events.CONTENT_URI
        putExtra(CalendarContract.Events.TITLE, title)
        putExtra(CalendarContract.Events.EVENT_LOCATION, location)
        if (description.isNotEmpty()) {
          putExtra(CalendarContract.Events.DESCRIPTION, description)
        }
        putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMillis.toLong())
        putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMillis.toLong())
        if (allDay) {
          // All-day events are UTC-midnight instants with the all-day
          // flag; JS sends UTC midnights for the chosen local date(s).
          putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true)
          putExtra(CalendarContract.Events.EVENT_TIMEZONE, "UTC")
        } else {
          // Without an explicit event timezone, some editors (Google Calendar)
          // display the epoch-millis instant in the calendar/account timezone
          // instead of the device timezone, shifting the shown wall time.
          putExtra(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
        }
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      // Opening an editor never means the user actually saved the event.
      promise.resolve(true)
    } catch (error: ActivityNotFoundException) {
      promise.reject("NO_CALENDAR_EDITOR", "Install a compatible calendar app", error)
    } catch (error: Exception) {
      promise.reject("CALENDAR_EDITOR_FAILED", error.message, error)
    }
  }

  override fun openExistingEvent(
    eventId: String, instanceStartMillis: Double, mode: String, title: String,
    startMillis: Double, endMillis: Double, location: String, promise: Promise
  ) {
    if (!eventId.matches(Regex("\\d{1,20}")) || (mode != "edit" && mode != "view") ||
      title.length > 200 || location.length > 500 ||
      !instanceStartMillis.isFinite() || !startMillis.isFinite() || !endMillis.isFinite()) {
      promise.reject("INVALID_EVENT", "Invalid event fields")
      return
    }
    try {
      val intent = Intent(
        if (mode == "edit") Intent.ACTION_EDIT else Intent.ACTION_VIEW
      ).apply {
        data = ContentUris.withAppendedId(
          CalendarContract.Events.CONTENT_URI, eventId.toLong()
        )
        // Prefill extras are honoured inconsistently by editors on edit;
        // worst case the event simply opens and the user edits manually.
        if (title.isNotEmpty()) putExtra(CalendarContract.Events.TITLE, title)
        if (location.isNotEmpty()) {
          putExtra(CalendarContract.Events.EVENT_LOCATION, location)
        }
        // EXTRA_EVENT_BEGIN_TIME identifies WHICH occurrence to open; it
        // is not a new start time. Sending the requested new start here
        // (as an earlier version did) asks the editor for an occurrence
        // that does not exist, and Google Calendar then just shows the
        // stored event unchanged. Always send the original instance.
        if (instanceStartMillis > 0) {
          putExtra(
            CalendarContract.EXTRA_EVENT_BEGIN_TIME,
            instanceStartMillis.toLong()
          )
        }
        // Best-effort prefill of the requested new times as column extras,
        // mirroring the documented TITLE extra for ACTION_EDIT. Editors
        // may ignore these (Google Calendar does as of Dec 2026, showing
        // the stored times for manual editing); that is a documented
        // limitation, not a silent change. Direct writes would need
        // WRITE_CALENDAR, which is deliberately out of scope.
        if (startMillis > 0) {
          putExtra(CalendarContract.Events.DTSTART, startMillis.toLong())
        }
        if (endMillis > 0) {
          putExtra(CalendarContract.Events.DTEND, endMillis.toLong())
        }
        // Same timezone lesson as create: always state the event timezone.
        putExtra(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      // Opening the editor/viewer never means anything was changed/deleted.
      promise.resolve(true)
    } catch (error: ActivityNotFoundException) {
      promise.reject("NO_CALENDAR_EDITOR", "Install a compatible calendar app", error)
    } catch (error: Exception) {
      promise.reject("CALENDAR_EDITOR_FAILED", error.message, error)
    }
  }

  override fun invalidate() {
    executor.shutdownNow()
    super.invalidate()
  }
}
