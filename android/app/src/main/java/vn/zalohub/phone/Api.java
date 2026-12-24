package vn.zalohub.phone;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Gọi máy chủ ZaloHub. Chỉ gọi từ luồng nền. */
final class Api {
    static final class HttpError extends IOException {
        final int code;
        HttpError(int code) {
            super("máy chủ trả mã " + code);
            this.code = code;
        }
    }

    static JSONObject call(Context context, String method, String path, JSONObject body) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences("zalohub", Context.MODE_PRIVATE);
        String server = prefs.getString("server", "");
        if (server.isEmpty()) throw new IOException("chưa nhập địa chỉ máy chủ");
        HttpURLConnection http = (HttpURLConnection) new URL(server + path).openConnection();
        try {
            http.setRequestMethod(method);
            http.setConnectTimeout(8000);
            http.setReadTimeout(8000);
            http.setRequestProperty("X-Device-Key", prefs.getString("key", ""));
            if (body != null) {
                http.setDoOutput(true);
                http.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = http.getOutputStream()) {
                    out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = http.getResponseCode();
            if (code >= 300) throw new HttpError(code);
            try (InputStream in = http.getInputStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                for (int n; (n = in.read(buffer)) > 0; ) bytes.write(buffer, 0, n);
                return new JSONObject(bytes.toString("UTF-8"));
            }
        } finally {
            http.disconnect();
        }
    }
}
