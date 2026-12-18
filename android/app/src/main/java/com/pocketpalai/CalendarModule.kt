package com.pocketpal

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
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

  override fun getEvents(startMillis: Double, endMillis: Double, promise: Promise) {
    if (!startMillis.isFinite() || !endMillis.isFinite() || endMillis <= startMillis ||
      endMillis - startMillis > 14.0 * 24 * 60 * 60 * 1000) {
      promise.reject("INVALID_RANGE", "Requested range must be 0-14 days")
      return
    }
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) !=
      PackageManager.PERMISSION_GRANTED) {
      promise.reject("PERMISSION_DENIED", "Calendar read permission not granted")
      return
    }
    executor.execute {
      try {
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
          CalendarContract.Instances.AVAILABILITY
        )
        val rows = JSONArray()
        context.contentResolver.query(uri.build(), columns, null, null,
          "${CalendarContract.Instances.BEGIN} ASC")?.use { cursor ->
          val idx = columns.map { cursor.getColumnIndex(it) }
          fun text(n: Int): String = if (idx[n] < 0 || cursor.isNull(idx[n])) "" else cursor.getString(idx[n])
          fun number(n: Int): Long = if (idx[n] < 0 || cursor.isNull(idx[n])) 0 else cursor.getLong(idx[n])
          while (cursor.moveToNext() && rows.length() < 100) {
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

  override fun openEventEditor(
    title: String, startMillis: Double, endMillis: Double, location: String, promise: Promise
  ) {
    if (title.isBlank() || title.length > 200 || location.length > 500 ||
      !startMillis.isFinite() || !endMillis.isFinite() || endMillis <= startMillis) {
      promise.reject("INVALID_EVENT", "Invalid event fields")
      return
    }
    try {
      val intent = Intent(Intent.ACTION_INSERT).apply {
        data = CalendarContract.Events.CONTENT_URI
        putExtra(CalendarContract.Events.TITLE, title)
        putExtra(CalendarContract.Events.EVENT_LOCATION, location)
        putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMillis.toLong())
        putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMillis.toLong())
        // Without an explicit event timezone, some editors (Google Calendar)
        // display the epoch-millis instant in the calendar/account timezone
        // instead of the device timezone, shifting the shown wall time.
        putExtra(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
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

  override fun invalidate() {
    executor.shutdownNow()
    super.invalidate()
  }
}
