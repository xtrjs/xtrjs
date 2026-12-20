// The folder of persisted stores on Android, files/xtr-store, found without code in the app: XtrFilesProvider (declared in
// this library's manifest, created by Android before Application.onCreate in the app's main process) and the XtrPackage
// constructor that autolinking calls with the app's Context (react-native.config.ts; it covers other processes that run
// React Native). It does not touch libxtr.so: SoLoader is not ready when the provider starts. XtrPackage hands the folder to
// the native side (cpp/xtr_files.h) once the library is loaded.
package dev.xtrjs;

import android.content.Context;
import java.io.File;

final class XtrFiles {
  private static String dir;

  private XtrFiles() {}

  static synchronized void remember(Context context) {
    if (dir != null || context == null) return;
    File files = context.getApplicationContext() != null ? context.getApplicationContext().getFilesDir() : context.getFilesDir();
    if (files != null) dir = new File(files, "xtr-store").getAbsolutePath();
  }

  static synchronized String dir() {
    return dir;
  }
}
