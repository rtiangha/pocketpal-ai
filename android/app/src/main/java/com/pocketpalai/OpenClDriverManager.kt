package com.pocketpal

import android.content.Context
import android.os.Build
import android.system.Os
import android.util.Log
import com.facebook.soloader.SoLoader
import java.io.File
import java.io.FileOutputStream

object OpenClDriverManager {
    private const val TAG = "OpenClDriverManager"
    private const val ASSET_SUBDIR = "opencl/arm64-v8a"
    // Marker files written by the Settings screen (src/utils/openclDriver.ts) live under files/<this>.
    private const val SETTINGS_DIR = "opencl-settings"

    private var initialized = false
    private var lastLoadedOk = false

    // libappmodules.so holds pocketpal_open_bundled_icd_driver(), which llama.rn's OpenCL ICD loader
    // looks up by name (it only finds the library if it is already loaded). Must be called after
    // SoLoader.init(). Never throws: UnsatisfiedLinkError is an Error, not an Exception, so it must
    // be caught explicitly or it kills startup.
    private fun ensureNativeLoaded(): Boolean =
        try {
            SoLoader.loadLibrary("appmodules")
            true
        } catch (t: Throwable) {
            Log.e(TAG, "libappmodules.so unavailable; skipping bundled OpenCL stack", t)
            false
        }

    @Synchronized
    fun prepareAndLoad(context: Context): Boolean {
        if (initialized) {
            return lastLoadedOk
        }
        initialized = true

        applyUserSettings(context)
        applyDebugSwitches(context)

        if (!Build.SUPPORTED_64_BIT_ABIS.contains("arm64-v8a")) {
            Log.w(TAG, "Device is not arm64-v8a; skipping bundled OpenCL stack")
            lastLoadedOk = false
            return false
        }

        if (!ensureNativeLoaded()) {
            lastLoadedOk = false
            return false
        }

        val targetDir = File(context.filesDir, "opencl/arm64-v8a")
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            Log.e(TAG, "Failed to create target directory: ${targetDir.absolutePath}")
            lastLoadedOk = false
            return false
        }

        try {
            extractAssetsIfNeeded(context, ASSET_SUBDIR, targetDir)
            lastLoadedOk = configureBundledDriver(context, targetDir)
        } catch (e: Throwable) {
            Log.e(TAG, "Error preparing the OpenCL driver stack", e)
            lastLoadedOk = false
        }

        return lastLoadedOk
    }

    // Settings > "Prepare OpenCL kernels at start" (src/utils/openclDriver.ts). The Settings screen
    // can only write files, and this runs at process start before any JavaScript, so the setting
    // is a marker file under files/opencl-settings; the file's presence means "off". It is applied
    // before the debug switches below, which can still override it.
    private fun applyUserSettings(context: Context) {
        try {
            if (File(context.filesDir, "$SETTINGS_DIR/warmup-off").exists()) {
                Os.setenv("GGML_OPENCL_NO_WARMUP", "1", true)
                Log.i(TAG, "OpenCL kernel warm-up turned off in Settings")
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Could not apply the OpenCL settings", t)
        }
    }

    // Only GGML_OPENCL_* and GGML_HEXAGON_* variables may be set from the opencl-env file below.
    private val ENV_FILE_KEY = Regex("^GGML_(OPENCL|HEXAGON)_[A-Z0-9_]+$")

    // Debug switches, read from files in the app's external files directory so they can be flipped
    // without a rebuild. Create or edit them from a computer, then force-stop and relaunch the app
    // (everything is read once, at start):
    //   adb shell touch /sdcard/Android/data/<applicationId>/files/opencl-profile
    //       -> GGML_OPENCL_PROFILE=1: time every OpenCL kernel and log a summary table when a model
    //          is released (slower while on; for diagnosing speed, not for normal use)
    //   adb shell touch /sdcard/Android/data/<applicationId>/files/opencl-no-warmup
    //       -> GGML_OPENCL_NO_WARMUP=1: skip the background kernel warm-up at start
    //   opencl-env: one KEY=VALUE per line (blank lines and #comments are ignored), for trying the
    //       OpenCL backend's kernel variants, e.g. GGML_OPENCL_Q6K_GEMV_O4_GLOBAL=0. Only
    //       GGML_OPENCL_* and GGML_HEXAGON_* names are accepted (the latter for the Hexagon backend,
    //       e.g. GGML_HEXAGON_VERBOSE=1), and the file wins over the two markers.
    // Delete a file to switch its options off again.
    // Precedence: the Settings environment box (turnip/env, applied later in
    // RNLlama.loadNative, which accepts any GGML_* name) wins over everything
    // set here, including GGML_HEXAGON_* variables from the opencl-env file
    // and the warmup-off user setting above; overrides are logged there. A
    // flat-file variable therefore only takes effect when the box does not
    // set the same key.
    private fun applyDebugSwitches(context: Context) {
        try {
            val dir = context.getExternalFilesDir(null) ?: return
            if (File(dir, "opencl-profile").exists()) {
                Os.setenv("GGML_OPENCL_PROFILE", "1", true)
                Log.i(TAG, "OpenCL kernel profiling requested (opencl-profile marker found)")
            }
            if (File(dir, "opencl-no-warmup").exists()) {
                Os.setenv("GGML_OPENCL_NO_WARMUP", "1", true)
                Log.i(TAG, "OpenCL kernel warm-up disabled (opencl-no-warmup marker found)")
            }
            val envFile = File(dir, "opencl-env")
            if (envFile.isFile) {
                for (raw in envFile.readLines()) {
                    val line = raw.trim()
                    if (line.isEmpty() || line.startsWith("#")) continue
                    val eq = line.indexOf('=')
                    if (eq <= 0) {
                        Log.w(TAG, "opencl-env: ignoring line without KEY=VALUE: $line")
                        continue
                    }
                    val key = line.substring(0, eq).trim()
                    val value = line.substring(eq + 1).trim()
                    if (!ENV_FILE_KEY.matches(key)) {
                        Log.w(TAG, "opencl-env: ignoring '$key' (only GGML_OPENCL_* and GGML_HEXAGON_* variables are accepted)")
                        continue
                    }
                    Os.setenv(key, value, true)
                    Log.i(TAG, "opencl-env: $key=$value")
                }
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Could not read the OpenCL debug switches", t)
        }
    }

    // Files the bundled Adreno OpenCL stack needs. The stack is only wired up when all of them
    // are present: the vendor library alone cannot initialise without its compiler.
    private val REQUIRED_FILES = listOf(
        "libOpenCL_adreno.so", "libCB.so", "libgsl.so", "libadreno_utils.so",
        "libllvm-qcom.so", "libadreno_compiler_cl.so", "libdmabufheap.so"
    )

    // llama.rn's OpenCL backend talks to the driver through the OpenCL ICD loader that is built
    // into librnllama. Pointing that loader at the bundle takes these environment variables, all
    // of which must be set before the first model/backend use (the loader reads them once):
    //  - OCL_ICD_FILENAMES: the single "vendor library" to use. The loader's library-loading hook
    //    recognises this name and asks libappmodules (pocketpal_open_bundled_icd_driver) to bring
    //    the bundle up through a private linker namespace.
    //  - OCL_ICD_VENDORS: an empty directory, so vendor files the phone itself ships under
    //    /vendor/Khronos/OpenCL/vendors are not enumerated in addition to ours.
    //  - POCKETPAL_OPENCL_DRIVER_DIR: where the bundle lives; read by
    //    pocketpal_open_bundled_icd_driver() in libappmodules.
    // If anything is missing nothing is set; the loader then finds no platform and OpenCL stays
    // off (CPU only) instead of crashing.
    private fun configureBundledDriver(context: Context, libDir: File): Boolean {
        // Settings > "OpenCL GPU driver" (src/utils/openclDriver.ts): the marker file means "off".
        // The files are still staged above so that the Settings screen can show the switch and
        // turn the driver back on.
        if (File(context.filesDir, "$SETTINGS_DIR/bundled-driver-off").exists()) {
            Log.i(TAG, "Bundled OpenCL driver turned off in Settings; OpenCL stays off")
            return false
        }
        val missing = REQUIRED_FILES.filter { !File(libDir, it).canRead() }
        if (missing.isNotEmpty()) {
            Log.w(TAG, "Bundled OpenCL stack incomplete (missing $missing); OpenCL stays off")
            return false
        }
        val vendorsDir = File(context.filesDir, "opencl/vendors")
        if (!vendorsDir.exists() && !vendorsDir.mkdirs()) {
            Log.w(TAG, "Cannot create ${vendorsDir.absolutePath}; OpenCL stays off")
            return false
        }
        Os.setenv("POCKETPAL_OPENCL_DRIVER_DIR", libDir.absolutePath, true)
        Os.setenv("OCL_ICD_VENDORS", vendorsDir.absolutePath, true)
        Os.setenv("OCL_ICD_FILENAMES", "pocketpal-bundled-opencl", true)
        Log.i(TAG, "Bundled OpenCL driver configured (${libDir.absolutePath})")
        return true
    }

    fun isLoaded(): Boolean = lastLoadedOk

    private fun extractAssetsIfNeeded(context: Context, assetDir: String, outDir: File) {
        val assetManager = context.assets
        val entries = assetManager.list(assetDir) ?: emptyArray()

        for (name in entries) {
            val assetPath = "$assetDir/$name"
            val outFile = File(outDir, name)

            assetManager.open(assetPath).use { input ->
                val assetBytes = input.readBytes()
                if (!outFile.exists() || outFile.length() != assetBytes.size.toLong()) {
                    FileOutputStream(outFile).use { output ->
                        output.write(assetBytes)
                    }
                    outFile.setReadable(true, false)
                    outFile.setExecutable(true, false)
                    Log.i(TAG, "Staged ${outFile.name} (${assetBytes.size} bytes)")
                }
            }
        }
    }
}

