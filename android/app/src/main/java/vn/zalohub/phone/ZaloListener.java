package vn.zalohub.phone;

import android.app.Notification;
import android.app.RemoteInput;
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

    // Tên khách -> nút trả lời gần nhất. Mất khi app khởi động lại: khách phải nhắn lại mới trả lời được.
    private final Map<String, Notification.Action> replies = new ConcurrentHashMap<>();
    private ScheduledExecutorService worker;

    @Override
    public void onListenerConnected() {
        if (worker != null) return;
        worker = Executors.newSingleThreadScheduledExecutor();
        worker.scheduleWithFixedDelay(this::sendPending, 1, 3, TimeUnit.SECONDS);
        StatusBarNotification[] active = getActiveNotifications();
        if (active != null) for (StatusBarNotification n : active) onNotificationPosted(n);
    }

    @Override
    public void onListenerDisconnected() {
        if (worker != null) worker.shutdownNow();
        worker = null;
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
        replies.put(name, reply);

        Parcelable[] messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (messages != null && messages.length > 0) {
            for (Parcelable item : messages) {
                Bundle message = (Bundle) item;
                CharSequence text = message.getCharSequence("text");
                // Không có người gửi nghĩa là tin do chính mình trả lời.
                boolean mine = message.getCharSequence("sender") == null && message.get("sender_person") == null;
                if (text != null && !mine) forward(name, text.toString(), message.getLong("time"));
            }
        } else {
            CharSequence text = extras.getCharSequence(Notification.EXTRA_TEXT);
            if (text != null) forward(name, text.toString(), n.when);
        }
    }

    private static Notification.Action replyAction(Notification n) {
        if (n.actions == null) return null;
        for (Notification.Action action : n.actions) {
            if (action.getRemoteInputs() != null && action.getRemoteInputs().length > 0) return action;
        }
        return null;
    }

    private void forward(String name, String text, long time) {
        worker.execute(() -> {
            // Máy chủ bỏ tin trùng theo mã này nên thông báo cập nhật lại không tạo tin mới.
            String id = time + "-" + Integer.toHexString((name + "\n" + text).hashCode());
            for (int attempt = 0; attempt < 3; attempt++) {
                try {
                    Api.call(this, "POST", "/api/phone/inbound",
                            new JSONObject().put("name", name).put("text", text).put("messageId", id));
                    return;
                } catch (Exception e) {
                    Log.w(TAG, "Chưa đẩy được tin: " + e.getMessage());
                    try { Thread.sleep(3000); } catch (InterruptedException stop) { return; }
                }
            }
        });
    }

    private void sendPending() {
        try {
            JSONArray messages = Api.call(this, "GET", "/api/phone/outbox", null).getJSONArray("messages");
            for (int i = 0; i < messages.length(); i++) {
                JSONObject message = messages.getJSONObject(i);
                boolean ok = reply(message.getString("name"), message.getString("text"));
                Api.call(this, "POST", "/api/phone/ack",
                        new JSONObject().put("id", message.getString("id")).put("ok", ok));
            }
        } catch (Exception e) {
            Log.w(TAG, "Chưa liên lạc được máy chủ: " + e.getMessage());
        }
    }

    private boolean reply(String name, String text) {
        Notification.Action action = replies.get(name);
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
