package dev.valware.prism;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;

/**
 * Files the agent hands over, fetched from the computer a piece at a time and opened here
 * with whatever opens that kind of file - for an APK, the installer. They are kept in the
 * app's own storage, which stays until the app is uninstalled or its data cleared, so a file
 * fetched once opens straight away the next time its card is tapped. Each file has a folder
 * of its own (its key), so two files with the same name never take each other's place, and
 * one only counts as saved once all of it has arrived.
 */
@CapacitorPlugin(name = "Files")
public class FilesPlugin extends Plugin {
  /** The name and key come from the computer: only their last parts, so they cannot point elsewhere. */
  private File dirFor(String key) {
    File dir = new File(getContext().getFilesDir(), "attachments");
    String k = new File(key == null ? "" : key).getName().replaceAll("[^A-Za-z0-9._-]", "_");
    if (!k.isEmpty()) dir = new File(dir, k);
    dir.mkdirs();
    return dir;
  }

  private File fileFor(String key, String name) {
    return new File(dirFor(key), new File(name).getName());
  }

  private File partFor(String key, String name) {
    return new File(dirFor(key), new File(name).getName() + ".part");
  }

  /** Whether this file is already here, whole: { saved }. A size of 0 or less is not checked. */
  @PluginMethod
  public void has(PluginCall call) {
    String name = call.getString("name", "");
    long size = call.getLong("size", 0L);
    File f = name.isEmpty() ? null : fileFor(call.getString("key", ""), name);
    boolean saved = f != null && f.isFile() && (size <= 0 || f.length() == size);
    JSObject out = new JSObject();
    out.put("saved", saved);
    call.resolve(out);
  }

  /** A piece of the file; it goes to a part file until finish() says all of it has arrived. */
  @PluginMethod
  public void save(PluginCall call) {
    String name = call.getString("name", "");
    String data = call.getString("data", "");
    boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
    if (name.isEmpty()) {
      call.reject("No file name");
      return;
    }
    try (FileOutputStream out = new FileOutputStream(partFor(call.getString("key", ""), name), append)) {
      out.write(Base64.decode(data, Base64.DEFAULT));
      call.resolve();
    } catch (Exception e) {
      call.reject(e.getMessage() == null ? "Could not save the file" : e.getMessage());
    }
  }

  /** All of it has arrived: the part file becomes the file. */
  @PluginMethod
  public void finish(PluginCall call) {
    String key = call.getString("key", "");
    String name = call.getString("name", "");
    File part = partFor(key, name);
    File done = fileFor(key, name);
    if (!part.isFile()) {
      call.reject("Nothing was saved for that file");
      return;
    }
    if (done.exists() && !done.delete()) {
      call.reject("Could not replace the earlier copy");
      return;
    }
    if (!part.renameTo(done)) {
      call.reject("Could not finish saving the file");
      return;
    }
    call.resolve();
  }

  @PluginMethod
  public void open(PluginCall call) {
    File f = fileFor(call.getString("key", ""), call.getString("name", ""));
    if (!f.isFile()) {
      call.reject("The file has not been fetched yet");
      return;
    }
    String n = f.getName();
    String ext = n.lastIndexOf('.') < 0 ? "" : n.substring(n.lastIndexOf('.') + 1).toLowerCase();
    String mime = "apk".equals(ext) ? "application/vnd.android.package-archive" : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
    if (mime == null) mime = "*/*";
    Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
    Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
    try {
      getActivity().startActivity(view);
      call.resolve();
    } catch (ActivityNotFoundException e) {
      call.reject("Nothing on this phone opens ." + ext + " files");
    }
  }
}
