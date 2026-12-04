package com.pocketpal

import android.app.Application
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
    // Enable Adreno large buffer support on Qualcomm A7X/A8X GPUs.
    // The OpenCL backend in llama.rn self-gates on GPU family and the
    // cl_qcom_large_buffer extension — this is a no-op on non-Adreno devices.
    // Must be set before SoLoader.init so the native library picks it up.
    // See: https://github.com/ggml-org/llama.cpp/pull/20997
    Os.setenv("GGML_OPENCL_ADRENO_USE_LARGE_BUFFER", "1", true)
    // Hexagon HMX re-enable test (v90): NHMX=1, MM_SELECT=2.
    // v89 proved HVX memcpy for VTCM is correct but decode did NOT speed
    // up (2.31/2.31/2.18 t/s vs v88's 2.12-2.23 t/s) — the memcpy was
    // never the bottleneck; the limit is the HVX matmul itself. HMX is
    // the matrix accelerator and the lever that changes the matmul, so
    // v90 re-enables it — but GATED by a drain-path self-test on the
    // DSP (dma_hmx_selftest in main.c): HMX is used only if the
    // self-test passes on all workers; if it fails, the backend falls
    // back to HVX-only (v89 behavior) and the build is never worse
    // than v89. NHMX=1 enables HMX (n_hmx = 1); MM_SELECT=2 selects
    // HMX -> HVX -> CPU (2 = HMX first, fall back to HVX then CPU;
    // 1 = HVX -> CPU; 0 = CPU only, unsupported). The old v68 comment
    // that "v68 doesn't have HMX" is wrong: v68 HAS HMX (first
    // generation, LLVM gates 8 of its instructions to v68), but its
    // drain path (cvt / mxmem=cvt, and llama.cpp's combined
    // mxmem:after.hf store) is unproven on v68 — that is what the
    // self-test proves. Must be set before SoLoader.init, like the
    // OpenCL var above, so ggml_hexagon_init (which getenv()s these at
    // backend registration) sees them.
    Os.setenv("GGML_HEXAGON_NHMX", "1", true)
    Os.setenv("GGML_HEXAGON_MM_SELECT", "2", true)
    // Hexagon HOSTBUF=0 (upstream llama.cpp PR #1125, PocketPal 1.25.0):
    // disable host buffers — on v73 they overflow the DSP address space
    // and abort at load; on the S21 (v68) the v83 run stalled on a DMA
    // transfer to a host-buffer address (0x40a00000) the engine cannot
    // complete. Must be set before SoLoader.init, like the lines above.
    Os.setenv("GGML_HEXAGON_HOSTBUF", "0", true)
    SoLoader.init(this, OpenSourceMergedSoMapping)
    if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED) {
      // If you opted-in for the New Architecture, we load the native entry point for this app.
      load()
    }
  }
}
