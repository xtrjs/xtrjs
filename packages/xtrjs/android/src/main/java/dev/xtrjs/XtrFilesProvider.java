// Only gives XtrFiles the app's Context at start (see XtrFiles.java); it serves nothing and is not exported.
package dev.xtrjs;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

public final class XtrFilesProvider extends ContentProvider {
  @Override
  public boolean onCreate() {
    XtrFiles.remember(getContext());
    return true;
  }

  @Override
  public @Nullable Cursor query(@NonNull Uri uri, @Nullable String[] projection, @Nullable String selection, @Nullable String[] selectionArgs, @Nullable String sortOrder) {
    return null;
  }

  @Override
  public @Nullable String getType(@NonNull Uri uri) {
    return null;
  }

  @Override
  public @Nullable Uri insert(@NonNull Uri uri, @Nullable ContentValues values) {
    return null;
  }

  @Override
  public int delete(@NonNull Uri uri, @Nullable String selection, @Nullable String[] selectionArgs) {
    return 0;
  }

  @Override
  public int update(@NonNull Uri uri, @Nullable ContentValues values, @Nullable String selection, @Nullable String[] selectionArgs) {
    return 0;
  }
}
