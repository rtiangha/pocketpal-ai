package com.pocketpal

import android.app.Application
import android.os.Build
import java.io.File
import android.system.Os
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.load
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.defaults.DefaultReactNativeHost
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader
import com.pocketpal.CalendarPackage
import com.pocketpal.KeepAwakePackage
import com.pocketpal.HardwareInfoPackage
import com.pocketpal.NavigationBarPackage
import com.pocketpal.download.DownloadPackage
import com.pocketpal.speech.SpeechPlaybackPackage

class MainApplication : Application(), ReactApplication {

  override val reactNativeHost: ReactNativeHost =
      object : DefaultReactNativeHost(this@MainApplication) {
        override fun getPackages(): List<ReactPackage> =
            PackageList(this).packages.apply {
              // Packages that cannot be autolinked yet can be added manually here, for example:
              // add(MyReactNativePackage())
              add(CalendarPackage())
              add(KeepAwakePackage())
              add(HardwareInfoPackage())
              add(DownloadPackage())
              add(NavigationBarPackage())
              add(SpeechPlaybackPackage())
            }

        override fun getJSMainModuleName(): String = "index"

        // Independent of BuildConfig.DEBUG: releaseE2e is `debuggable=true`
        // for `adb run-as` but must still load the baked bundle, not from
        // a locally-running Metro server.
        override fun getUseDeveloperSupport(): Boolean = BuildConfig.USE_DEV_SUPPORT

        override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
        override val isHermesEnabled: Boolean = BuildConfig.IS_HERMES_ENABLED
      }

  override val reactHost: ReactHost
    get() = getDefaultReactHost(applicationContext, reactNativeHost)

  override fun onCreate() {
    super.onCreate()
    // Adreno large buffer support makes ggml-opencl compile its kernels with
    // "-qcom-enable-large-buffer", which only newer drivers (Adreno 7xx/8xx,
    // cl_qcom_large_buffer) accept. Older GPUs such as the Adreno 660 fail the
    // kernel compile ("Unsupported OpenCL user option") and ggml-opencl then calls
    // exit(1), killing the app as soon as a model uses the OpenCL backend. The
    // variable is read when the backend initialises, so it is only set on
    // SoCs known to have a supporting GPU; everything else leaves it unset.
    // See: https://github.com/ggml-org/llama.cpp/pull/20997
    if (adrenoLargeBufferSupported()) {
      Os.setenv("GGML_OPENCL_ADRENO_USE_LARGE_BUFFER", "1", true)
    }
    // Hexagon knob test (branch: hexagon): force HVX-only, no HMX.
    // The S21's Hexagon 780 DSP is arch v68; llama.cpp PR #24954 removed
    // support for arch < v73 because HMX is now required, and the backend
    // caps v68 up to v73 and tries to use HMX, which v68 doesn't have —
    // that's why any DSP offload hangs. NHMX=0 is the global HMX
    // kill-switch (n_hmx = 0, no HMX threads); MM_SELECT=1 forces the
    // matmul path to HVX -> CPU. If this works, the DSP path is viable on
    // v68 without reverting ggml-hexagon; if it still hangs, the revert
    // (or the v68 bypass fix from PR #17394) is the next step.
    // Must be set before SoLoader.init, like the OpenCL var above, so
    // ggml_hexagon_init (which getenv()s these at backend registration)
    // sees them.
    // Settings > "Hexagon HMX (experimental)", Snapdragon 888 only: use the v68 HMX matmul
    // instead. The marker file is written by src/utils/hexagonHmx.ts.
    if (hexagonHmxEnabled()) {
      Os.setenv("GGML_HEXAGON_HMX_V68", "1", true)
    } else {
      Os.setenv("GGML_HEXAGON_NHMX", "0", true)
      Os.setenv("GGML_HEXAGON_MM_SELECT", "1", true)
    }
    // Upstream #1125: Hexagon host buffers off, so models load on
    // Snapdragon 8 Gen 2. The S21 does not need it (it loads with host
    // buffers on), but the fork tried HOSTBUF=0 in v84 and it changed
    // nothing for the v68 hang — it only removed the host-buffer address.
    Os.setenv("GGML_HEXAGON_HOSTBUF", "0", true)
    SoLoader.init(this, OpenSourceMergedSoMapping)
    // Needs SoLoader (it loads libappmodules.so, which holds the JNI shim), so it
    // runs after init. llama.rn only loads its OpenCL backend later, from JS.
    OpenClDriverManager.prepareAndLoad(this)
    if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED) {
      // If you opted-in for the New Architecture, we load the native entry point for this app.
      load()
    }
  }

  private fun hexagonHmxEnabled(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        Build.SOC_MODEL.uppercase() == "SM8350" &&
        File(filesDir, "hexagon/hmx_v68_enabled").exists()

  // Allowlist (fail closed): unknown SoCs simply don't get the optimisation.
  // SM8450/SM8475 = Snapdragon 8 Gen 1 / 8+ Gen 1 (Adreno 730), SM8550 = 8 Gen 2
  // (740), SM8650 = 8 Gen 3 (750), SM8750 = 8 Elite (830), SM8850 = 8 Elite Gen 5.
  private fun adrenoLargeBufferSupported(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
    return Build.SOC_MODEL.uppercase() in
        setOf("SM8450", "SM8475", "SM8550", "SM8650", "SM8750", "SM8850")
  }
}

