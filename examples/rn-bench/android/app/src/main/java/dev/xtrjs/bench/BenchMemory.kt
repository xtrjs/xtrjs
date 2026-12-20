package dev.xtrjs.bench

import android.system.Os
import android.system.OsConstants
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import java.io.File

// NativeModules.BenchMemory.rss(): the resident memory of the app process in bytes (/proc/self/statm), and rssPeak(),
// its peak so far (VmHWM), read synchronously on the JS thread. The persistence benchmark (store/persist.ts) samples it before and after a load or a
// save; iOS has global.__benchMemory (native/ios/RnBenchFactoryDelegate.mm) instead.
class BenchMemoryModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName(): String = NAME

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun rss(): Double {
    val pages = File("/proc/self/statm").readText().trim().split(" ")[1].toDouble()
    return pages * Os.sysconf(OsConstants._SC_PAGESIZE)
  }

  /** The peak resident memory of the process so far, in bytes (VmHWM of /proc/self/status). */
  @ReactMethod(isBlockingSynchronousMethod = true)
  fun rssPeak(): Double {
    val line = File("/proc/self/status").readLines().firstOrNull { it.startsWith("VmHWM:") } ?: return Double.NaN
    return line.removePrefix("VmHWM:").trim().removeSuffix("kB").trim().toDouble() * 1024
  }

  companion object {
    const val NAME = "BenchMemory"
  }
}

class BenchMemoryPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      if (name == BenchMemoryModule.NAME) BenchMemoryModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
        BenchMemoryModule.NAME to
            ReactModuleInfo(BenchMemoryModule.NAME, BenchMemoryModule::class.java.name, false, false, false, false))
  }
}
