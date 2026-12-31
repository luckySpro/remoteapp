package com.mjgroup.remoteapp;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.FileUtils;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Two pages in one window. `home` is the list of computers and comes with the app (mobile/). `remote` is the page that
 * the computer itself serves. This class only does what a page cannot: permissions, full screen, downloads, back.
 */
public final class MainActivity extends Activity {
    /** Browsers trust *.localhost like HTTPS, so the page may use the camera, and it may still ask plain-http computers. */
    private static final String HOME = "http://app.localhost";
    private static final String LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final int ASK_NETWORK = 1;
    private static final int ASK_CAMERA = 2;
    private static final int PICK_FILES = 3;
    private static final long PATIENCE_MS = 15000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tooLong = () -> fail("timeout");
    private FrameLayout root;
    private WebView home;
    private WebView remote;
    private View full;
    private WebChromeClient.CustomViewCallback leaveFull;
    private PermissionRequest camera;
    private ValueCallback<Uri[]> files;
    /** The computer whose page is loading or open, for example http://192.168.1.20:7544. Null on the start page. */
    private String origin;
    private boolean loading;
    private boolean pictureOpen;
    private int color;
    private boolean justAllowed;
    private String wanted;
    private final Runnable again = () -> remote.loadUrl(wanted);
    private OnBackInvokedCallback backInFull; // Android 13
    private final Runnable hideBars = this::fit;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        setContentView(root);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            // Bars that somebody pulls in over a picture lie on it for a moment, so the picture does not change its size.
            int system = WindowInsets.Type.systemBars();
            boolean over = onlyPicture();
            Insets bars = insets.getInsets((over ? 0 : system) | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            main.removeCallbacks(hideBars);
            boolean shown = insets.isVisible(WindowInsets.Type.statusBars()) || insets.isVisible(WindowInsets.Type.navigationBars());
            if (over && shown) main.postDelayed(hideBars, 3000);
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        home = page(new HomeClient(), new HomeChrome());
        home.addJavascriptInterface(new HomeShell(), "RemoteAppShell");
        remote = page(new RemoteClient(), new RemoteChrome());
        remote.addJavascriptInterface(new RemoteShell(), "RemoteAppShell");
        remote.setDownloadListener((url, agent, disposition, type, length) -> {
            if (origin != null && origin.equals(originOf(url))) new Download(this, url, agent, disposition, type).start();
        });
        remote.setVisibility(View.GONE);
        home.loadUrl(HOME + "/index.html");
        if (Build.VERSION.SDK_INT >= 33) {
            backInFull = this::back;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        }
    }

    private WebView page(WebViewClient client, WebChromeClient chrome) {
        WebView view = new WebView(this);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setTextZoom(100);
        view.setBackgroundColor(Color.TRANSPARENT);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setWebViewClient(client);
        view.setWebChromeClient(chrome);
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));
        return view;
    }

    /* ---------- going from one page to the other ---------- */

    private void open(String url) {
        String next = originOf(url);
        if (next == null) return;
        origin = next;
        loading = true;
        main.removeCallbacks(tooLong);
        main.removeCallbacks(again);
        main.postDelayed(tooLong, PATIENCE_MS);
        wanted = url;
        remote.loadUrl(url);
    }

    private void arrived() {
        loading = justAllowed = false;
        main.removeCallbacks(tooLong);
        home.setVisibility(View.GONE);
        remote.setVisibility(View.VISIBLE);
        remote.requestFocus();
        tellHome("opened", null);
    }

    private void fail(String reason) {
        String url = origin;
        showHome();
        try {
            tellHome("failed", new JSONObject().put("url", url).put("reason", reason));
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    /** A computer shows its picture to one device at a time, so leaving the page also lets go of the computer. */
    private void showHome() {
        main.removeCallbacks(tooLong);
        main.removeCallbacks(again);
        origin = null;
        loading = justAllowed = false;
        if (leaveFull != null) leaveFull.onCustomViewHidden();
        pictureOpen = false;
        fit();
        remote.stopLoading();
        remote.loadUrl("about:blank");
        remote.setVisibility(View.GONE);
        home.setVisibility(View.VISIBLE);
        home.requestFocus();
        tellHome("shown", null);
    }

    /** Calls a function of window.raShell. JSON is also valid JavaScript. */
    private void tellHome(String function, Object value) {
        home.evaluateJavascript("window.raShell?." + function + "(" + (value == null ? "" : value) + ")", null);
    }

    private void back() {
        WindowInsets insets = root.getRootWindowInsets();
        if (full != null && insets != null && insets.isVisible(WindowInsets.Type.ime())) {
            root.getWindowInsetsController().hide(WindowInsets.Type.ime());
            return;
        }
        boolean away = remote.getVisibility() == View.VISIBLE;
        View before = full;
        (away ? remote : home).evaluateJavascript("Boolean(window.raShell?.back())", used -> {
            // Of two quick steps the first may have left full screen or the computer already.
            if ("true".equals(used) || before != full || away != (remote.getVisibility() == View.VISIBLE)) return;
            if (full != null) leaveFull.onCustomViewHidden();
            else if (away) showHome();
            else moveTaskToBack(true);
        });
    }

    /** The same as in onShowCustomView, for a key and for Android 11 and 12. */
    @Override
    @SuppressWarnings("GestureBackNavigation") // the callback in onCreate serves the gesture
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (full == null || event.getKeyCode() != KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event);
        if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) back();
        return true;
    }

    @Override
    @SuppressWarnings({"deprecation", "GestureBackNavigation"}) // Android 11 and 12 have nothing else.
    public void onBackPressed() {
        back();
    }

    /* ---------- screen ---------- */

    private boolean onlyPicture() {
        return full != null || (pictureOpen && getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE);
    }

    /** On its side the phone has no room to spare, so an open picture gets the whole screen. */
    private void fit() {
        root.setBackgroundColor(full == null ? color : Color.BLACK);
        WindowInsetsController bars = root.getWindowInsetsController();
        if (bars != null) {
            // With transient bars the first swipe from the edge would only show the bars of the system. This way it is the step back.
            bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_DEFAULT); // on Android 11 the same number means the same
            if (onlyPicture()) bars.hide(WindowInsets.Type.systemBars());
            else bars.show(WindowInsets.Type.systemBars());
        }
        root.requestApplyInsets(); // the space around the page also depends on onlyPicture()
        if (pictureOpen) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void turnForPicture() {
        if (full == null) return;
        remote.evaluateJavascript("Boolean(window.raShell?.wide())", wide -> {
            if (full != null && "true".equals(wide)) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        });
    }

    @Override
    public void onConfigurationChanged(Configuration next) {
        super.onConfigurationChanged(next);
        fit();
    }

    /** The system draws the clock over the color of the page. */
    private void tint(String css) {
        Matcher rgb = Pattern.compile("^rgba?\\((\\d+), (\\d+), (\\d+)").matcher(css);
        if (!rgb.find()) return;
        color = Color.rgb(Integer.parseInt(rgb.group(1)), Integer.parseInt(rgb.group(2)), Integer.parseInt(rgb.group(3)));
        if (full == null) root.setBackgroundColor(color);
        int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        WindowInsetsController bars = root.getWindowInsetsController();
        if (bars != null) bars.setSystemBarsAppearance(Color.luminance(color) > 0.5f ? light : 0, light);
    }

    /* ---------- permissions ---------- */

    private boolean has(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == ASK_NETWORK) {
            justAllowed = granted;
            tellHome("network", granted);
        }
        if (code == ASK_CAMERA && camera != null) {
            if (granted) camera.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else camera.deny();
            camera = null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code != PICK_FILES || files == null) return;
        Uri[] picked = null;
        ClipData several = data == null ? null : data.getClipData();
        if (result == RESULT_OK && several != null) {
            picked = new Uri[several.getItemCount()];
            for (int i = 0; i < picked.length; i++) picked[i] = several.getItemAt(i).getUri();
        } else if (result == RESULT_OK && data != null && data.getData() != null) {
            picked = new Uri[] {data.getData()};
        }
        files.onReceiveValue(picked);
        files = null;
    }

    private void start(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException none) {
            Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show();
        }
    }

    private void browse(String url) {
        Uri uri = Uri.parse(url);
        if ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) start(new Intent(Intent.ACTION_VIEW, uri));
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush(); // the sign-ins
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacks(hideBars);
        main.removeCallbacks(tooLong);
        main.removeCallbacks(again);
        home.destroy();
        remote.destroy();
        super.onDestroy();
    }

    /** Scheme, name and port, or null for anything but http(s). */
    private static String originOf(String url) {
        Uri uri = Uri.parse(url);
        boolean web = "http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme());
        return web && uri.getEncodedAuthority() != null ? (uri.getScheme() + "://" + uri.getEncodedAuthority()).toLowerCase(java.util.Locale.ROOT) : null;
    }

    private byte[] asset(String name) throws IOException {
        try (InputStream in = getAssets().open("app/" + name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            FileUtils.copy(in, out);
            return out.toByteArray();
        }
    }

    /* ---------- the start page ---------- */

    private final class HomeShell {
        @JavascriptInterface
        public void post(String json) {
            main.post(() -> {
                try {
                    receive(new JSONObject(json));
                } catch (JSONException broken) {
                    throw new IllegalArgumentException(broken);
                }
            });
        }

        private void receive(JSONObject message) throws JSONException {
            switch (message.getString("type")) {
                case "open" -> open(message.getString("url"));
                case "cancel" -> {
                    if (loading) showHome();
                }
                case "network" -> {
                    if (Build.VERSION.SDK_INT < 37 || has(LOCAL_NETWORK)) tellHome("network", true);
                    else requestPermissions(new String[] {LOCAL_NETWORK}, ASK_NETWORK);
                }
                case "theme" -> {
                    if (home.getVisibility() == View.VISIBLE) tint(message.getString("color"));
                }
                case "settings" -> start(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)));
                case "browse" -> browse(message.getString("url"));
                default -> { }
            }
        }
    }

    private final class HomeClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (!url.startsWith(HOME + "/")) return null;
            String name = request.getUrl().getPath().substring(1);
            String type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".svg") ? "image/svg+xml" : "text/plain";
            try {
                return new WebResourceResponse(type, "utf-8", new ByteArrayInputStream(asset(name)));
            } catch (IOException missing) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
            }
        }

        /** The start page never leads anywhere by itself. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }
    }

    private final class HomeChrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean video = request.getResources().length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(request.getResources()[0]);
            if (!video) request.deny();
            else if (has(Manifest.permission.CAMERA)) request.grant(request.getResources());
            else {
                camera = request;
                requestPermissions(new String[] {Manifest.permission.CAMERA}, ASK_CAMERA);
            }
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            camera = null;
        }
    }

    /* ---------- the page of a computer ---------- */

    /** Any page in `remote` can call this, so it holds only what a computer may do to the phone. */
    private final class RemoteShell {
        @JavascriptInterface
        public void post(String json) {
            main.post(() -> {
                if (origin == null || loading) return;
                try {
                    receive(new JSONObject(json));
                } catch (JSONException broken) {
                    // Not from remote.js.
                }
            });
        }

        /** Text only. Android itself refuses while the app is not in front, and tells the person when it is read. */
        @JavascriptInterface
        public String paste() {
            ClipData clip = getSystemService(ClipboardManager.class).getPrimaryClip();
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            return text == null ? "" : text.toString();
        }

        private void receive(JSONObject message) throws JSONException {
            switch (message.getString("type")) {
                case "page" -> {
                    pictureOpen = message.getBoolean("open");
                    fit();
                    tint(message.getString("color"));
                    tellHome("info", message.put("url", origin));
                }
                case "turn" -> turnForPicture();
                case "home" -> showHome();
                case "add" -> {
                    showHome();
                    tellHome("add", null);
                }
                case "copy" -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("RemoteApp", message.getString("text")));
                default -> { }
            }
        }
    }

    private final class RemoteClient extends WebViewClient {
        private boolean broken;

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (!request.isForMainFrame()) return false;
            String fragment = request.getUrl().getEncodedFragment();
            String next = originOf(url);
            if (next != null && next.equals(origin)) return false;
            if (next != null && fragment != null && fragment.startsWith("skin=")) {
                // The page switches to another computer it lists.
                tellHome("visited", JSONObject.quote(url));
                open(url);
            } else browse(url);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            broken = false;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (loading && !broken && origin != null && origin.equals(originOf(url))) arrived();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (origin == null || broken || !origin.equals(originOf(url))) return;
            if (loading) arrived();
            try {
                view.evaluateJavascript(new String(asset("remote.js"), StandardCharsets.UTF_8), null);
            } catch (IOException missing) {
                throw new IllegalStateException(missing);
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame() || origin == null || !origin.equals(originOf(request.getUrl().toString()))) return;
            broken = true;
            if (justAllowed && loading) {
                // The answer can reach the app a moment before the system lets it through.
                justAllowed = false;
                main.postDelayed(again, 1000);
                return;
            }
            fail("unreachable");
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (origin == null || !origin.equals(originOf(error.getUrl()))) return;
            broken = true;
            fail("certificate");
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }
    }

    private final class RemoteChrome extends WebChromeClient {
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (full != null) {
                callback.onCustomViewHidden();
                return;
            }
            full = view;
            // WebView takes the step back for itself and always leaves full screen, unless somebody stands in front of it.
            if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, backInFull);
            leaveFull = callback;
            root.addView(view, new FrameLayout.LayoutParams(-1, -1));
            view.requestFocus();
            fit();
            turnForPicture();
        }

        @Override
        public void onHideCustomView() {
            if (full == null) return;
            root.removeView(full);
            full = null;
            if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backInFull);
            leaveFull = null;
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            fit();
            remote.requestFocus();
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (files != null) files.onReceiveValue(null);
            files = callback;
            Intent pick = params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(pick, PICK_FILES);
                return true;
            } catch (ActivityNotFoundException none) {
                files = null;
                return false;
            }
        }
    }
}
