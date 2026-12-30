package com.mjgroup.remoteapp;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.FileUtils;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Puts a file from the computer into the phone's Downloads folder. The system's own download service is another app:
 * it does not have this app's permission for the local network.
 */
final class Download extends Thread {
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final String url;
    private final String agent;
    private final String cookie;
    private final String type;
    private final String name;

    Download(Context context, String url, String agent, String disposition, String type) {
        this.context = context.getApplicationContext();
        this.url = url;
        this.agent = agent;
        this.type = type;
        cookie = CookieManager.getInstance().getCookie(url);
        Matcher utf8 = Pattern.compile("filename\\*=UTF-8''([^;]+)", Pattern.CASE_INSENSITIVE).matcher(disposition == null ? "" : disposition);
        name = utf8.find() ? Uri.decode(utf8.group(1)) : URLUtil.guessFileName(url, disposition, type);
    }

    @Override
    public void run() {
        say(R.string.saving);
        ContentResolver store = context.getContentResolver();
        Uri file = null;
        try {
            HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(60000);
            connection.setRequestProperty("User-Agent", agent);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode());
            ContentValues entry = new ContentValues();
            entry.put(MediaStore.Downloads.DISPLAY_NAME, name);
            entry.put(MediaStore.Downloads.MIME_TYPE, type == null || type.isEmpty() ? "application/octet-stream" : type);
            entry.put(MediaStore.Downloads.IS_PENDING, 1);
            file = store.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, entry);
            if (file == null) throw new IOException("No entry in Downloads");
            try (InputStream in = connection.getInputStream(); OutputStream out = store.openOutputStream(file)) {
                FileUtils.copy(in, out);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            store.update(file, done, null, null);
            say(R.string.saved);
        } catch (IOException | RuntimeException failure) {
            if (file != null) store.delete(file, null, null);
            say(R.string.not_saved);
        }
    }

    private void say(int text) {
        main.post(() -> Toast.makeText(context, context.getString(text, name), Toast.LENGTH_SHORT).show());
    }
}
