package vn.zalohub.phone;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Màn hình cài đặt: địa chỉ máy chủ, khóa thiết bị và hai quyền cần bật. */
public class MainActivity extends Activity {
    private TextView status;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        SharedPreferences prefs = getSharedPreferences("zalohub", MODE_PRIVATE);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, pad);

        EditText server = field(box, "Địa chỉ máy chủ, ví dụ http://192.168.1.10:3000", prefs.getString("server", ""));
        EditText key = field(box, "Khóa thiết bị", prefs.getString("key", ""));
        key.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);

        button(box, "1. Lưu cài đặt", () -> {
            prefs.edit()
                    .putString("server", server.getText().toString().trim().replaceAll("/+$", ""))
                    .putString("key", key.getText().toString().trim())
                    .apply();
            status.setText("Đã lưu. Bật tiếp hai quyền bên dưới.");
        });
        button(box, "2. Cho phép đọc thông báo",
                () -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
        button(box, "3. Không để điện thoại tắt app (tiết kiệm pin)",
                () -> startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)));
        button(box, "Kiểm tra kết nối", () -> {
            status.setText("Đang kiểm tra…");
            new Thread(() -> {
                String result;
                try {
                    Api.call(this, "GET", "/api/status", null);
                    result = "✅ Thấy máy chủ. Trạng thái trên web sẽ xanh sau khi bật quyền đọc thông báo.";
                } catch (Exception e) {
                    result = "❌ Không kết nối được: " + e.getMessage();
                }
                String text = result;
                runOnUiThread(() -> status.setText(text));
            }).start();
        });

        status = new TextView(this);
        box.addView(status);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(box);
        setContentView(scroll);
    }

    private EditText field(LinearLayout box, String label, String value) {
        TextView title = new TextView(this);
        title.setText(label);
        box.addView(title);
        EditText input = new EditText(this);
        input.setSingleLine();
        input.setText(value);
        box.addView(input);
        return input;
    }

    private void button(LinearLayout box, String label, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setOnClickListener(v -> action.run());
        box.addView(button);
    }
}
