package vn.zalohub.phone;

import android.app.Notification;
import android.app.RemoteInput;
import android.content.ComponentName;
import android.content.SharedPreferences;
import android.os.Build;
import android.content.Intent;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/** Đọc thông báo tin nhắn Zalo và trả lời qua nút "Trả lời" của chính thông báo đó. */
public class ZaloListener extends NotificationListenerService {
    private static final String ZALO = "com.zing.zalo";
    private static final String TAG = "ZaloHub";

    // Khóa hội thoại -> nút trả lời gần nhất. Mất khi app khởi động lại: khách phải nhắn lại mới trả lời được.
    private final Map<String, Notification.Action> replies = new ConcurrentHashMap<>();
    private ScheduledExecutorService worker;

    @Override
    public void onListenerConnected() {
        if (worker != null) return;
        worker = Executors.newSingleThreadScheduledExecutor();
        worker.scheduleWithFixedDelay(() -> { flush(); sendPending(); }, 1, 3, TimeUnit.SECONDS);
        StatusBarNotification[] active = getActiveNotifications();
        if (active != null) for (StatusBarNotification n : active) onNotificationPosted(n);
    }

    @Override
    public void onListenerDisconnected() {
        if (worker != null) worker.shutdownNow();
        worker = null;
        // Xin hệ thống nối lại, tránh app im lặng sau khi bị tắt nền.
        requestRebind(new ComponentName(this, ZaloListener.class));
    }

    @Override
    public void onNotificationPosted(StatusBarNotification posted) {
        if (worker == null || !ZALO.equals(posted.getPackageName())) return;
        Notification n = posted.getNotification();
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        Notification.Action reply = replyAction(n);
        Bundle extras = n.extras;
        // Không có nút trả lời thì không phải tin nhắn chat; tin nhóm bị bỏ qua.
        if (reply == null || extras.getBoolean("android.isGroupConversation")) return;
        CharSequence title = extras.getCharSequence("android.conversationTitle");
        if (title == null) title = extras.getCharSequence(Notification.EXTRA_TITLE);
        if (title == null) return;
        String name = title.toString().replaceAll("\\s*\\(\\d+[^)]*\\)\\s*$", "").trim();
        String thread = Build.VERSION.SDK_INT >= 26 && n.getShortcutId() != null ? n.getShortcutId() : "";
        replies.put(thread.isEmpty() ? "tb:" + name : "tbid:" + thread, reply);

        Parcelable[] messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (messages != null && messages.length > 0) {
            for (Parcelable item : messages) {
                Bundle message = (Bundle) item;
                CharSequence text = message.getCharSequence("text");
                // Không có người gửi nghĩa là tin do chính mình trả lời.
                boolean mine = message.getCharSequence("sender") == null && message.get("sender_person") == null;
                if (text != null && !mine) forward(name, thread, text.toString(), message.getLong("time"));
            }
        } else {
            CharSequence text = extras.getCharSequence(Notification.EXTRA_TEXT);
            if (text != null) forward(name, thread, text.toString(), n.when);
        }
    }

    private static Notification.Action replyAction(Notification n) {
        if (n.actions == null) return null;
        for (Notification.Action action : n.actions) {
            if (action.getRemoteInputs() != null && action.getRemoteInputs().length > 0) return action;
        }
        return null;
    }

    private void forward(String name, String thread, String text, long time) {
        worker.execute(() -> {
            // Máy chủ bỏ tin trùng theo mã này nên thông báo cập nhật lại không tạo tin mới.
            String id = time + "-" + Integer.toHexString((name + "\n" + text).hashCode());
            try {
                enqueue("/api/phone/inbound", new JSONObject().put("name", name).put("thread", thread)
                        .put("text", text).put("time", time).put("messageId", id));
                flush();
            } catch (Exception e) {
                Log.w(TAG, "Không lưu được tin: " + e.getMessage());
            }
        });
    }

    // Hàng chờ lưu trên điện thoại: mất mạng hay tắt app thì tin vẫn còn để gửi sau. Chỉ dùng trên luồng worker.
    private SharedPreferences store() {
        return getSharedPreferences("zalohub-queue", MODE_PRIVATE);
    }

    private JSONArray queue() throws Exception {
        return new JSONArray(store().getString("items", "[]"));
    }

    private void enqueue(String path, JSONObject body) throws Exception {
        JSONArray items = queue();
        items.put(new JSONObject().put("path", path).put("body", body));
        while (items.length() > 500) items.remove(0);
        store().edit().putString("items", items.toString()).commit();
    }

    private void flush() {
        try {
            JSONArray items = queue();
            while (items.length() > 0) {
                JSONObject item = items.getJSONObject(0);
                try {
                    Api.call(this, "POST", item.getString("path"), item.getJSONObject("body"));
                } catch (Api.HttpError e) {
                    // Sai khóa hoặc máy chủ lỗi thì giữ lại; yêu cầu bị từ chối hẳn thì bỏ để không kẹt hàng.
                    if (e.code == 401 || e.code >= 500) return;
                }
                items.remove(0);
                store().edit().putString("items", items.toString()).commit();
            }
        } catch (Exception e) {
            Log.w(TAG, "Còn tin chờ gửi lên máy chủ: " + e.getMessage());
        }
    }

    private void sendPending() {
        try {
            JSONArray messages = Api.call(this, "GET", "/api/phone/outbox", null).getJSONArray("messages");
            for (int i = 0; i < messages.length(); i++) {
                JSONObject message = messages.getJSONObject(i);
                boolean ok = reply(message.getString("key"), message.getString("text"));
                // Xác nhận cũng đi qua hàng chờ để không bị thất lạc.
                enqueue("/api/phone/ack", new JSONObject().put("id", message.getString("id")).put("ok", ok)
                        .put("reason", ok ? "" : "Điện thoại không còn nút trả lời cho khách này. Hãy trả lời trên Zalo."));
            }
            flush();
        } catch (Exception e) {
            Log.w(TAG, "Chưa liên lạc được máy chủ: " + e.getMessage());
        }
    }

    private boolean reply(String key, String text) {
        Notification.Action action = replies.get(key);
        if (action == null) return false;
        try {
            Intent intent = new Intent();
            Bundle values = new Bundle();
            for (RemoteInput input : action.getRemoteInputs()) values.putCharSequence(input.getResultKey(), text);
            RemoteInput.addResultsToIntent(action.getRemoteInputs(), intent, values);
            action.actionIntent.send(this, 0, intent);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Không trả lời được: " + e.getMessage());
            return false;
        }
    }
}
