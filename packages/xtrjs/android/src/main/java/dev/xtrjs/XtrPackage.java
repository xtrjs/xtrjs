// XTR package for Android: React Native autolinking links it (PackageList), without touching
// MainApplication. It provides no Java modules: loading the class loads libxtr.so, whose JNI_OnLoad registers the
// «Xtr» C++ TurboModule (synchronous install() and files(), see cpp/XtrModule.h). If the library fails to load, the app keeps
// working and each *.xtr.ts uses its JavaScript version.
//
// Autolinking calls the constructor with the app's Context (react-native.config.ts): with it, or with what XtrFilesProvider
// found at start, the native side gets the folder of persisted stores (XtrFiles.java).
package dev.xtrjs;

import android.content.Context;
import android.util.Log;
import androidx.annotation.Nullable;
import com.facebook.react.BaseReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import com.facebook.soloader.SoLoader;
import java.util.HashMap;

public class XtrPackage extends BaseReactPackage {
  private static boolean loaded;

  static {
    try {
      SoLoader.loadLibrary("xtr");
      loaded = true;
    } catch (Throwable e) {
      Log.w("xtr", "[xtr] libxtr.so could not be loaded: *.xtr.ts files run as JavaScript", e);
    }
    giveFilesDir();
  }

  public XtrPackage() {}

  public XtrPackage(Context context) {
    XtrFiles.remember(context);
    giveFilesDir();
  }

  private static void giveFilesDir() {
    String dir = XtrFiles.dir();
    if (!loaded || dir == null) return;
    try {
      setFilesDir(dir);
    } catch (Throwable e) {
      Log.w("xtr", "[xtr] the folder of persisted stores could not be set", e);
    }
  }

  // android/src/main/cpp/OnLoad.cpp: xtr::files::configure (the first folder stays).
  private static native void setFilesDir(String dir);

  @Override
  public @Nullable NativeModule getModule(String name, ReactApplicationContext reactContext) {
    return null;
  }

  @Override
  public ReactModuleInfoProvider getReactModuleInfoProvider() {
    return HashMap::new;
  }
}
