package dev.xtrjs.bench

import android.os.Bundle
import android.system.Os
import android.view.WindowManager
import java.util.Locale
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "RnBench"

  // `-e tz <zone>` (scripts/run-emu.sh, TZ_APP): the time zone of this process, before Hermes starts. Bionic
  // reads TZ before persist.sys.timezone, so Hermes and the native code see the zone without touching the emulator's.
  // `-e locale <tag>` (LOCALE_APP): the default locale of this process (Locale.setDefault, which Hermes's Intl reads
  // on Android), without touching the emulator's.
  override fun onCreate(savedInstanceState: Bundle?) {
    intent?.getStringExtra("tz")?.let { Os.setenv("TZ", it, true) }
    intent?.getStringExtra("locale")?.let { Locale.setDefault(Locale.forLanguageTag(it)) }
    super.onCreate(savedInstanceState)
    // The screen stays on while the app is open (long runs on a physical phone), like isIdleTimerDisabled on iOS.
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  // `adb shell am start -n dev.xtrjs.bench/.MainActivity -e mode checks` launches the checks
  // (checks/run.ts) instead of the benchmark: the extras `mode` (mode) and `upTo` (until) reach App as props.
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      object : DefaultReactActivityDelegate(this, mainComponentName) {
        override fun getLaunchOptions(): Bundle =
            Bundle().apply {
              putString("mode", intent?.getStringExtra("mode"))
              putString("upTo", intent?.getStringExtra("upTo"))
            }
      }
}
