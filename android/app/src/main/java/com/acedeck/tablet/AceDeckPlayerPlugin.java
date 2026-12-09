package com.acedeck.tablet;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

@CapacitorPlugin(name = "AceDeckPlayer")
public class AceDeckPlayerPlugin extends Plugin {

    private static final String[] ACESTREAM_PACKAGES = new String[] {
        "org.acestream.node.web",
        "org.acestream.media",
        "org.acestream.node",
        "org.acestream.core",
        "org.acestream.core.atv"
    };

    private static final String VLC_PACKAGE = "org.videolan.vlc";
    private static final String[] MX_PACKAGES = new String[] {
        "com.mxtech.videoplayer.pro",
        "com.mxtech.videoplayer.ad"
    };

    private boolean isPackageInstalled(String pkg) {
        try {
            getContext().getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    @PluginMethod
    public void checkInstalledPlayers(PluginCall call) {
        boolean hasAce = false;
        for (String pkg : ACESTREAM_PACKAGES) {
            if (isPackageInstalled(pkg)) {
                hasAce = true;
                break;
            }
        }
        boolean hasVlc = isPackageInstalled(VLC_PACKAGE);
        boolean hasMx = false;
        for (String pkg : MX_PACKAGES) {
            if (isPackageInstalled(pkg)) {
                hasMx = true;
                break;
            }
        }

        JSObject ret = new JSObject();
        ret.put("aceStream", hasAce);
        ret.put("vlc", hasVlc);
        ret.put("mxPlayer", hasMx);
        call.resolve(ret);
    }

    @PluginMethod
    public void launchAceStreamApp(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        for (String pkg : ACESTREAM_PACKAGES) {
            Intent launch = pm.getLaunchIntentForPackage(pkg);
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    getContext().startActivity(launch);
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("launched", pkg);
                    call.resolve(ret);
                    return;
                } catch (Exception ignored) {
                    // Try next Ace Stream package
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", false);
        ret.put("error", "ไม่พบแอป Ace Stream บนแท็บเล็ต");
        call.resolve(ret);
    }

    @PluginMethod
    public void openAceStream(PluginCall call) {
        String cid = call.getString("cid", "").trim();
        if (!cid.matches("^[a-fA-F0-9]{40}$")) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "Invalid Ace Stream Content ID");
            call.resolve(ret);
            return;
        }

        Uri uri = Uri.parse("acestream://" + cid);
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("launched", "Ace Stream");
            call.resolve(ret);
        } catch (ActivityNotFoundException e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "ไม่พบแอป Ace Stream บนแท็บเล็ต กรุณาติดตั้ง Ace Stream Media / Engine");
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", e.getMessage() != null ? e.getMessage() : "ไม่สามารถเปิดแอป Ace Stream ได้");
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void openExternalPlayer(PluginCall call) {
        String url = call.getString("url", "").trim();
        String lowerUrl = url.toLowerCase(Locale.ROOT);
        if (!(lowerUrl.startsWith("http://") || lowerUrl.startsWith("https://"))) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "Invalid stream URL");
            call.resolve(ret);
            return;
        }

        String title = call.getString("title", "AceDeck Stream");
        String mimeType = call.getString("mimeType", "video/*");
        String preferredPlayer = call.getString("preferredPlayer", "auto");
        Uri uri = Uri.parse(url);

        // 1. Prefer VLC directly whenever preferredPlayer is "vlc" or "auto" (avoids Ace Stream Pro paywall)
        boolean preferVlc = "vlc".equalsIgnoreCase(preferredPlayer) || "auto".equalsIgnoreCase(preferredPlayer);
        if (preferVlc && isPackageInstalled(VLC_PACKAGE)) {
            Intent vlcIntent = new Intent(Intent.ACTION_VIEW);
            vlcIntent.setDataAndType(uri, mimeType);
            vlcIntent.setPackage(VLC_PACKAGE);
            vlcIntent.putExtra("title", title);
            vlcIntent.putExtra("from_start", true);
            vlcIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getContext().startActivity(vlcIntent);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("launched", "VLC");
                call.resolve(ret);
                return;
            } catch (Exception ignored) {
                // Fall through to generic video player chooser
            }
        }

        // 2. Generic Android video player chooser (supports VLC, MX Player, Ace Stream Player, etc.)
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, mimeType);
        intent.putExtra("title", title);

        PackageManager pm = getContext().getPackageManager();
        if (intent.resolveActivity(pm) == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "ไม่พบแอปเล่นวิดีโอบนแท็บเล็ต กรุณาติดตั้ง VLC for Android");
            call.resolve(ret);
            return;
        }

        Intent chooser = Intent.createChooser(intent, "เปิดสตรีมด้วยแอปเล่นวิดีโอ");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            getContext().startActivity(chooser);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("launched", "External Player");
            call.resolve(ret);
        } catch (ActivityNotFoundException e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "ไม่พบแอปเล่นวิดีโอบนแท็บเล็ต กรุณาติดตั้ง VLC for Android");
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", e.getMessage() != null ? e.getMessage() : "ไม่สามารถเปิดแอปเล่นวิดีโอได้");
            call.resolve(ret);
        }
    }

    private static final int MAX_FILENAME_LENGTH = 120;

    private static String sanitizeFilename(String raw) {
        if (raw == null) return "acedeck-export.txt";
        String normalized = raw.replace('\\', '/').trim();
        int lastSlash = normalized.lastIndexOf('/');
        String base = lastSlash >= 0 ? normalized.substring(lastSlash + 1) : normalized;
        while (base.contains("..")) {
            base = base.replace("..", "");
        }
        base = base.replaceAll("[\\x00-\\x1f<>:\"/\\\\|?*]", "").trim();
        while (base.startsWith(".")) {
            base = base.substring(1).trim();
        }
        if (base.isEmpty()) return "acedeck-export.txt";
        if (base.length() > MAX_FILENAME_LENGTH) {
            int dot = base.lastIndexOf('.');
            if (dot > 0 && dot >= base.length() - 12) {
                String ext = base.substring(dot);
                int maxStem = Math.max(1, MAX_FILENAME_LENGTH - ext.length());
                base = base.substring(0, Math.min(dot, maxStem)) + ext;
            } else {
                base = base.substring(0, MAX_FILENAME_LENGTH);
            }
        }
        return base;
    }

    @PluginMethod
    public void saveTextFile(PluginCall call) {
        String content = call.getString("content");
        if (content == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "Missing file content");
            call.resolve(ret);
            return;
        }

        String safeName = sanitizeFilename(call.getString("filename", "acedeck-export.txt"));
        String rawMime = call.getString("mimeType", "text/plain");
        String safeMime = (rawMime != null && !rawMime.trim().isEmpty()) ? rawMime.trim() : "text/plain";
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            Uri itemUri = null;
            try {
                itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (itemUri == null) {
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("error", "ไม่สามารถสร้างไฟล์ในโฟลเดอร์ Download ได้");
                    call.resolve(ret);
                    return;
                }

                try (OutputStream out = resolver.openOutputStream(itemUri)) {
                    if (out == null) {
                        throw new IOException("ไม่สามารถเปิดสตรีมสำหรับเขียนไฟล์ได้");
                    }
                    out.write(bytes);
                    out.flush();
                }

                ContentValues doneValues = new ContentValues();
                doneValues.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(itemUri, doneValues, null, null);

                String resolvedName = safeName;
                try (Cursor cursor = resolver.query(
                    itemUri,
                    new String[] { OpenableColumns.DISPLAY_NAME },
                    null,
                    null,
                    null
                )) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (idx >= 0) {
                            String queried = cursor.getString(idx);
                            if (queried != null && !queried.trim().isEmpty()) {
                                resolvedName = queried;
                            }
                        }
                    }
                } catch (Exception ignored) {
                    // Fallback to safeName
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", resolvedName);
                ret.put("location", "Download");
                call.resolve(ret);
            } catch (Exception e) {
                if (itemUri != null) {
                    try {
                        resolver.delete(itemUri, null, null);
                    } catch (Exception ignored) {
                        // Best-effort cleanup of pending row
                    }
                }
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", e.getMessage() != null ? e.getMessage() : "ไม่สามารถบันทึกไฟล์ได้");
                call.resolve(ret);
            }
            return;
        }

        // Android < 10 fallback: write to cache dir and share via FileProvider without extra storage permissions
        try {
            File outFile = new File(getContext().getCacheDir(), safeName);
            try (FileOutputStream fos = new FileOutputStream(outFile, false)) {
                fos.write(bytes);
                fos.flush();
            }

            Uri shareUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                outFile
            );
            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(safeMime);
            shareIntent.putExtra(Intent.EXTRA_STREAM, shareUri);
            shareIntent.putExtra(Intent.EXTRA_SUBJECT, safeName);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, "บันทึกหรือแชร์ไฟล์ " + safeName);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("filename", safeName);
            ret.put("location", "Share");
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", e.getMessage() != null ? e.getMessage() : "ไม่สามารถส่งออกไฟล์ได้");
            call.resolve(ret);
        }
    }
}
