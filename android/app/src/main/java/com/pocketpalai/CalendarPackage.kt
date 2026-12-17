package com.pocketpal

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.pocketpal.specs.NativeCalendarModuleSpec

/** Follow the existing native package registration convention in MainApplication.kt. */
class CalendarPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == NativeCalendarModuleSpec.NAME) CalendarModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      NativeCalendarModuleSpec.NAME to ReactModuleInfo(
        NativeCalendarModuleSpec.NAME,
        CalendarModule::class.java.name,
        false, false, false, true
      )
    )
  }
}
