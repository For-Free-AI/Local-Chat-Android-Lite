package com.chat.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.view.Window;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

public class MainActivity extends Activity {

    private static final int REQ_PICK = 102;   // 会话导入（文本）
    private static final int REQ_PHOTO = 103;  // 拍照
    private static final int REQ_IMG = 104;    // 相册选图
    private static final int REQ_DOC = 105;    // 文件选择

    /** 上传文件体积上限（原始字节）：图片 / 文档 */
    private static final long IMG_CAP = 4L * 1024 * 1024;
    private static final long DOC_CAP = 1L * 1024 * 1024;
    /** 本应用内部共享文件的 authority（拍照输出） */
    private static final String AUTHORITY = "com.chat.app.files";

    private WebView web;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    /** 进行中的连接，支持从 JS 侧取消。 */
    private final java.util.concurrent.ConcurrentHashMap<String, HttpURLConnection> conns =
            new java.util.concurrent.ConcurrentHashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().requestFeature(Window.FEATURE_NO_TITLE);
        try { getWindow().setStatusBarColor(0xFF121110); } catch (Throwable ignored) {}

        tts = new TextToSpeech(this, status -> {
            ttsReady = (status == TextToSpeech.SUCCESS);
            if (ttsReady) {
                try { tts.setLanguage(Locale.SIMPLIFIED_CHINESE); } catch (Throwable ignored) {}
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String utteranceId) {}
                    @Override public void onDone(String utteranceId) { eval("window.__ttsDone&&window.__ttsDone()"); }
                    @Override public void onError(String utteranceId) { eval("window.__ttsDone&&window.__ttsDone()"); }
                });
            }
        });

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        // 页面自管深浅色（CSS color-scheme + data-theme），禁掉 WebView 的算法性强制变黑，
        // 否则系统深色模式下浅色主题会被 WebView 擅自反色染脏
        try { s.setForceDark(WebSettings.FORCE_DARK_OFF); } catch (Throwable ignored) {}
        if (Build.VERSION.SDK_INT >= 33) {
            try { s.setAlgorithmicDarkeningAllowed(false); } catch (Throwable ignored) {}
        }
        web.setBackgroundColor(0xFF121110);
        web.setWebChromeClient(new WebChromeClient());
        // 拦截外链：一律交给系统浏览器，避免聊天页面被导航走
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && (url.startsWith("http://") || url.startsWith("https://")
                        || url.startsWith("mailto:"))) {
                    openExternal(url);
                    return true;
                }
                return false;
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        setContentView(web);
        web.loadUrl("file:///android_asset/chat.html");
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        for (HttpURLConnection c : conns.values()) { try { c.disconnect(); } catch (Throwable ignored) {} }
        conns.clear();
        if (tts != null) { tts.shutdown(); tts = null; }
        super.onDestroy();
    }

    /** JS -> Java：网络流式请求 / TTS / 分享 / 文件选择 / 上传。 */
    class Bridge {

        @JavascriptInterface
        public void stream(final String reqId, final String urlStr, final String method,
                           final String body, final int timeoutMs) {
            new Thread(new Runnable() {
                public void run() {
                    HttpURLConnection conn = null;
                    try {
                        URL url = new URL(urlStr);
                        conn = (HttpURLConnection) url.openConnection();
                        conns.put(reqId, conn);
                        conn.setRequestMethod(method == null || method.isEmpty() ? "POST" : method);
                        conn.setRequestProperty("Content-Type", "application/json");
                        conn.setRequestProperty("Accept", "text/event-stream, application/json");
                        // 探测类短超时（≤10s）用更激进的连接超时
                        conn.setConnectTimeout(timeoutMs > 0 && timeoutMs <= 10000 ? 2500 : 8000);
                        conn.setReadTimeout(timeoutMs > 0 ? timeoutMs : 300000);
                        if (body != null && !body.isEmpty() && !"GET".equals(conn.getRequestMethod())) {
                            conn.setDoOutput(true);
                            OutputStream os = conn.getOutputStream();
                            os.write(body.getBytes(StandardCharsets.UTF_8));
                            os.flush();
                        }
                        int code = conn.getResponseCode();
                        InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                        if (in == null) {
                            eval("window.__error(" + q(reqId) + ", " + q("HTTP " + code + "：服务无响应") + ")");
                            return;
                        }
                        java.io.BufferedReader reader = new java.io.BufferedReader(
                                new java.io.InputStreamReader(in, StandardCharsets.UTF_8));
                        String line;
                        while ((line = reader.readLine()) != null) {
                            eval("window.__chunk(" + q(reqId) + ", " + q(line + "\n") + ")");
                        }
                        reader.close();
                        eval("window.__done(" + q(reqId) + ", " + code + ")");
                    } catch (Exception e) {
                        String msg = e.getMessage() == null ? e.toString() : e.getMessage();
                        eval("window.__error(" + q(reqId) + ", " + q(msg) + ")");
                    } finally {
                        conns.remove(reqId);
                        if (conn != null) conn.disconnect();
                    }
                }
            }).start();
        }

        /** TTS 朗读（中文优先）。 */
        @JavascriptInterface
        public void ttsSpeak(final String text) {
            runOnUiThread(new Runnable() { public void run() {
                if (tts == null || !ttsReady) { eval("window.__ttsError(" + q("TTS 初始化中，请稍后再试") + ")"); return; }
                tts.stop();
                String t = text.length() > 4000 ? text.substring(0, 4000) : text;
                tts.speak(t, TextToSpeech.QUEUE_FLUSH, null, "chat");
            }});
        }

        @JavascriptInterface
        public void ttsStop() {
            runOnUiThread(new Runnable() { public void run() {
                if (tts != null && ttsReady) tts.stop();
            }});
        }

        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(new Runnable() { public void run() {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, title);
                send.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(send, title));
            }});
        }

        /** 会话导入专用：读取文本文件内容回传 __imported。 */
        @JavascriptInterface
        public void pickFile() {
            runOnUiThread(new Runnable() { public void run() {
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.setType("*/*");
                startActivityForResult(Intent.createChooser(pick, "选择会话文件"), REQ_PICK);
            }});
        }

        /** 拍照：输出写入本应用私有目录，经自有 ContentProvider 以 content:// 授予相机写入。 */
        @JavascriptInterface
        public void takePhoto() {
            runOnUiThread(new Runnable() { public void run() {
                try {
                    File f = new File(getFilesDir(), "capture.jpg");
                    if (f.exists()) f.delete();
                    Uri uri = Uri.parse("content://" + AUTHORITY + "/capture.jpg");
                    Intent it = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    // 通过 ClipData + GRANT 标志把临时写权限授予相机应用（无需 FileProvider / androidx）
                    it.setClipData(ClipData.newRawUri("out", uri));
                    it.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    it.putExtra(MediaStore.EXTRA_OUTPUT, uri);
                    startActivityForResult(it, REQ_PHOTO);
                } catch (Throwable e) {
                    attError("无法启动相机");
                }
            }});
        }

        /** 相册选图。 */
        @JavascriptInterface
        public void pickImage() {
            runOnUiThread(new Runnable() { public void run() {
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.setType("image/*");
                try {
                    startActivityForResult(Intent.createChooser(pick, "选择图片"), REQ_IMG);
                } catch (Throwable e) {
                    attError("无法打开图片选择器");
                }
            }});
        }

        /** 任意文件（按文本内容读取）。 */
        @JavascriptInterface
        public void pickDoc() {
            runOnUiThread(new Runnable() { public void run() {
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(pick, "选择文件"), REQ_DOC);
                } catch (Throwable e) {
                    attError("无法打开文件选择器");
                }
            }});
        }

        /** 打开消息里的外部链接。 */
        @JavascriptInterface
        public void openUrl(final String url) {
            runOnUiThread(new Runnable() { public void run() {
                if (!openExternal(url)) {
                    eval("window.__toast(" + q("无法打开该链接") + ")");
                }
            }});
        }

        /** 取消进行中的请求（断开底层连接）。 */
        @JavascriptInterface
        public void cancel(String reqId) {
            HttpURLConnection c = reqId == null ? null : conns.remove(reqId);
            if (c != null) { try { c.disconnect(); } catch (Throwable ignored) {} }
        }

        /** 当前系统是否深色模式（跟随系统主题用；WebView 的 prefers-color-scheme
            在部分版本上不随系统切换，因此由 Java 直接读夜间模式配置）。 */
        @JavascriptInterface
        public boolean sysDark() {
            int mode = getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
            return mode == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        }

        /** 同步状态栏/导航栏颜色与 JS 主题；浅色底时切换为深色图标保证可见。 */
        @JavascriptInterface
        public void setStatusBarColor(final String color) {
            runOnUiThread(new Runnable() { public void run() {
                try {
                    int c = android.graphics.Color.parseColor(
                            color == null || color.isEmpty() ? "#121110" : color);
                    Window w = getWindow();
                    w.setStatusBarColor(c);
                    w.setNavigationBarColor(c);
                    // 亮度 > 140 视为浅色底 → 系统栏图标改深色
                    boolean light = (0.299 * android.graphics.Color.red(c)
                            + 0.587 * android.graphics.Color.green(c)
                            + 0.114 * android.graphics.Color.blue(c)) > 140;
                    android.view.View decor = w.getDecorView();
                    if (Build.VERSION.SDK_INT >= 30) {
                        android.view.WindowInsetsController ic = w.getInsetsController();
                        if (ic != null) {
                            int appearance = light
                                    ? (android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                      | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
                                    : 0;
                            ic.setSystemBarsAppearance(appearance,
                                    android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                    | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                        }
                    } else {
                        int f = decor.getSystemUiVisibility();
                        if (light) f |= android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                        else f &= ~android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                        decor.setSystemUiVisibility(f);
                    }
                } catch (Throwable ignored) {}
            }});
        }

        /** 模型探测专用：GET 整包读取响应，按唯一 reqId 回调，不与聊天流共用状态。 */
        @JavascriptInterface
        public void probe(final String reqId, final String urlStr, final int timeoutMs) {
            new Thread(new Runnable() { public void run() {
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(urlStr);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("Accept", "application/json");
                    conn.setConnectTimeout(4000);
                    conn.setReadTimeout(timeoutMs > 0 ? timeoutMs : 8000);
                    conns.put(reqId, conn);
                    int code = conn.getResponseCode();
                    InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    if (in != null) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            out.write(buf, 0, n);
                            if (out.size() > 256 * 1024) break; // 防御超大响应
                        }
                    }
                    eval("window.__probeResult(" + q(reqId) + "," + q(urlStr) + ","
                            + code + "," + q(out.toString("UTF-8")) + ")");
                } catch (Exception e) {
                    String msg = e.getMessage() == null ? e.toString() : e.getMessage();
                    eval("window.__probeFail(" + q(reqId) + "," + q(urlStr) + "," + q(msg) + ")");
                } finally {
                    conns.remove(reqId);
                    if (conn != null) conn.disconnect();
                }
            } }).start();
        }
    }

    /* ================= 上传附件结果处理 ================= */

    @Override
    protected void onActivityResult(int code, int res, Intent data) {
        super.onActivityResult(code, res, data);
        if (res != RESULT_OK) return;
        if (code == REQ_PICK) { importSession(data); return; }
        if (code == REQ_PHOTO) { handlePhoto(data); return; }
        if (code == REQ_IMG || code == REQ_DOC) handlePicked(code, data);
    }

    /** 拍照结果：优先读私有目录里的 capture.jpg（读后即删）；部分相机忽略
        EXTRA_OUTPUT 只回缩略图，此时从 extras 取 data 兜底。 */
    private void handlePhoto(Intent data) {
        File f = new File(getFilesDir(), "capture.jpg");
        if (f.exists() && f.length() > 0) {
            try {
                byte[] raw = readBytes(new FileInputStream(f), 24L * 1024 * 1024);
                f.delete();
                byte[] fitted = fitImage(raw);
                if (fitted == raw && raw.length > IMG_CAP) { attError("照片过大且无法压缩"); return; }
                sendAtt("拍照.jpg", "image/jpeg", fitted);
            } catch (Exception e) {
                f.delete();
                attError("读取照片失败");
            }
            return;
        }
        if (data != null && data.getExtras() != null
                && data.getExtras().get("data") instanceof Bitmap) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            ((Bitmap) data.getExtras().get("data")).compress(Bitmap.CompressFormat.JPEG, 90, out);
            sendAtt("拍照.jpg", "image/jpeg", out.toByteArray());
            return;
        }
        attError("未获取到照片");
    }

    /** 相册 / 文件选择结果。 */
    private void handlePicked(int code, Intent data) {
        if (data == null || data.getData() == null) { attError("未选择文件"); return; }
        Uri uri = data.getData();
        String mime = null;
        try { mime = getContentResolver().getType(uri); } catch (Throwable ignored) {}
        boolean isImg = code == REQ_IMG || (mime != null && mime.startsWith("image/"));
        try {
            InputStream in = getContentResolver().openInputStream(uri);
            // 图片放宽读取上限，交给 fitImage 降采样；文档严格 1MB
            byte[] raw = readBytes(in, isImg ? 24L * 1024 * 1024 : DOC_CAP + 1);
            if (!isImg && raw.length > DOC_CAP) { attError("文件过大（上限 1MB）"); return; }
            if (isImg) {
                byte[] fitted = fitImage(raw);
                if (fitted == raw && raw.length > IMG_CAP) { attError("图片过大且无法压缩"); return; }
                sendAtt(queryName(uri), (mime == null || mime.equals("image/*")) ? "image/jpeg" : mime, fitted);
            } else {
                sendAtt(queryName(uri), mime == null ? "text/plain" : mime, raw);
            }
        } catch (Exception e) {
            attError("读取文件失败");
        }
    }

    /** 统一回传 JS：图片 → kind:image（base64 原样），其余 → kind:text（JS 端解码为文本）。 */
    private void sendAtt(String name, String mime, byte[] bytes) {
        try {
            JSONObject o = new JSONObject();
            o.put("name", name);
            o.put("mime", mime);
            o.put("kind", mime != null && mime.startsWith("image/") ? "image" : "text");
            o.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            eval("window.__att(" + q(o.toString()) + ")");
        } catch (Throwable e) {
            attError("处理失败");
        }
    }

    private void attError(String msg) {
        try {
            eval("window.__att(" + q("{\"err\":" + JSONObject.quote(msg) + "}") + ")");
        } catch (Throwable ignored) {}
    }

    /** 从 MediaStore 查询显示名；查不到给通用名。 */
    private String queryName(Uri uri) {
        Cursor c = null;
        try {
            c = getContentResolver().query(uri, null, null, null, null);
            if (c != null) {
                int idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (idx >= 0 && c.moveToFirst()) {
                    String n = c.getString(idx);
                    if (n != null && !n.trim().isEmpty()) return n;
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (c != null) try { c.close(); } catch (Throwable ignored) {}
        }
        return "文件";
    }

    /** 限量读取输入流。 */
    private static byte[] readBytes(InputStream in, long cap) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > cap) throw new IOException("文件过大");
            }
        } finally {
            try { in.close(); } catch (IOException ignored) {}
        }
        return out.toByteArray();
    }

    /** 图片超过 2MB 时降采样 + 降质量重压为 JPEG，避免 base64 撑爆 localStorage。
        返回值等于入参表示未压缩（调用方据此判断是否超限拒绝）。 */
    private static byte[] fitImage(byte[] raw) {
        if (raw.length <= 2L * 1024 * 1024) return raw;
        final long target = 2L * 1024 * 1024;
        try {
            BitmapFactory.Options bo = new BitmapFactory.Options();
            bo.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(raw, 0, raw.length, bo);
            if (bo.outWidth <= 0 || bo.outHeight <= 0) return raw;
            int sample = 1;
            while ((bo.outWidth / (sample * 2) >= 640) && (bo.outHeight / (sample * 2) >= 640)) sample *= 2;
            for (int attempt = 0; attempt < 3; attempt++) {
                BitmapFactory.Options o2 = new BitmapFactory.Options();
                o2.inSampleSize = sample;
                Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length, o2);
                if (bmp == null) return raw;
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                bmp.compress(Bitmap.CompressFormat.JPEG, 80, out);
                bmp.recycle();
                byte[] res = out.toByteArray();
                if (res.length <= target || sample >= 32) return res;
                sample *= 2;
            }
            return raw;
        } catch (Throwable t) {
            return raw;
        }
    }

    /* ================= 会话导入（原有功能）================= */

    private void importSession(Intent data) {
        if (data == null || data.getData() == null) return;
        try {
            InputStream in = getContentResolver().openInputStream(data.getData());
            java.io.BufferedReader r = new java.io.BufferedReader(
                    new java.io.InputStreamReader(in, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[4096];
            int n;
            while ((n = r.read(buf)) > 0) sb.append(buf, 0, n);
            r.close();
            eval("window.__imported(" + q(sb.toString()) + ")");
        } catch (Exception e) {
            eval("window.__importError(" + q(e.getMessage() == null ? "读取失败" : e.getMessage()) + ")");
        }
    }

    /* ================= 内部文件共享 Provider（拍照输出用）=================
       仅授予私有目录文件的临时读写，替代需要 androidx 的 FileProvider。 */
    public static class ShareFileProvider extends ContentProvider {
        @Override public boolean onCreate() { return true; }
        @Override public String getType(Uri uri) { return "image/jpeg"; }
        @Override
        public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
            File f = new File(getContext().getFilesDir(), new File(uri.getPath()).getName());
            // 目录穿越防御：只允许单级文件名
            if (!f.getParentFile().equals(getContext().getFilesDir())) throw new FileNotFoundException();
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.parseMode(mode));
        }
        @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
        @Override public Uri insert(Uri u, ContentValues v) { return null; }
        @Override public int delete(Uri u, String s, String[] a) { return 0; }
        @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
    }

    /* ================= 通用 ================= */

    private boolean openExternal(String url) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return true;
        } catch (Throwable e) {
            return false;
        }
    }

    private static String q(String s) { return JSONObject.quote(s == null ? "" : s); }

    private void eval(final String script) {
        runOnUiThread(new Runnable() {
            public void run() {
                if (isFinishing() || isDestroyed()) return; // 销毁后网络线程回调不再触碰 WebView
                web.evaluateJavascript(script, null);
            }
        });
    }
}
