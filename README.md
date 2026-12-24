# ZaloHub: hộp thư chung cho nhiều tài khoản Zalo

## Chạy

Cần Node.js 20 trở lên. Không phải cài thêm thư viện.

Bấm đúp `chay.bat` (hoặc `npm start`), mở http://localhost:3000. Lần đầu, tạo tài khoản quản trị **ngay trên máy chủ**, sau đó tạo tài khoản Zalo và tài khoản nhân viên trong mục Quản trị. Kiểm thử: `npm test`.

## Dữ liệu và sao lưu

- Dữ liệu ở `data/db.json`. Mỗi ngày tự sao một bản vào `data/backup/`, giữ 30 ngày.
- Bản sao nằm cùng ổ đĩa, nên hãy chép thêm thư mục `data` sang ổ khác định kỳ.
- Khôi phục: tắt máy chủ, chép một file trong `backup` đè lên `db.json`.
- File này chứa tin nhắn và thông tin khách hàng, không chia sẻ ra ngoài.
- Toàn bộ nằm trong một file, phù hợp đội nhỏ. Khi tin nhắn lên đến hàng trăm nghìn nên chuyển sang cơ sở dữ liệu.

## Tính năng

- Nhiều tài khoản Zalo trong một hộp thư, mỗi tài khoản một màu, đếm tin chưa đọc.
- Trả lời nhanh, emoji, nhãn, ghi chú khách, phân công người phụ trách.
- Báo tin mới: âm thanh, thẻ nổi, viền sáng, thông báo Windows, tiêu đề tab nhấp nháy.
- Admin: tạo, sửa, khóa nhân viên; chọn Zalo mỗi người được chat.
- Ca làm: nhân viên bấm Vào ca / Ra ca, hệ thống tự cộng giờ theo ngày, tuần, tháng. Admin xem bảng công, sửa lượt quên bấm, xuất CSV.
- Phân ca: khung ca và lịch tuần để tham khảo (không ảnh hưởng đến giờ công); không thay cho nút Vào ca.
- Khóa nhắn tin: nhân viên chưa vào ca không xem, không gửi và không nhận thông báo tin nhắn. Admin không bị giới hạn.
- Thống kê tin trong ngày và thời gian phản hồi.

## Kết nối Zalo thật: chưa có

Web app **chưa nối với Zalo**. Zalo không cung cấp API chính thức cho tài khoản cá nhân, và trang web không thể nhúng ứng dụng Zalo cài trên máy.

| Cách | Ưu điểm | Rủi ro |
|---|---|---|
| Zalo Official Account (OA) | Chính thức, ổn định | Cần doanh nghiệp xác thực, có thể tính phí; khách nhắn vào OA, không vào số cá nhân |
| Phần mềm phụ điều khiển Zalo PC / Zalo trên điện thoại Android | Giữ số cá nhân, dùng app cài | Dễ hỏng khi Zalo cập nhật, có thể bị khóa tài khoản |
| Thư viện không chính thức (giả lập Zalo Web) | Làm nhanh | Trái yêu cầu không dùng bản web, dễ bị khóa tài khoản |

### Cổng cầu nối (đã có sẵn)

Phần mềm kết nối gọi 3 đường dẫn, gửi kèm header `X-Api-Key` (lấy ở Quản trị → Tài khoản Zalo):

- `POST /api/bridge/inbound` với `{ "externalId", "name", "phone", "text", "messageId" }`: báo tin khách gửi đến.
- `GET /api/bridge/outbox`: lấy tin nhân viên đang chờ gửi.
- `POST /api/bridge/ack` với `{ "id", "ok": true }`: xác nhận đã gửi.

Hiện chỉ hỗ trợ tin chữ.

## Cho nhiều máy trong công ty dùng chung

Mặc định máy chủ chỉ nhận kết nối từ chính máy đó. Để máy nhân viên truy cập an toàn cần HTTPS (cũng là điều kiện để hiện thông báo Windows trên máy họ). Cách làm trong mạng nội bộ với [mkcert](https://github.com/FiloSottile/mkcert), thay `192.168.1.10` bằng địa chỉ IP của máy chủ:

```powershell
mkcert -install
```

```powershell
mkcert -cert-file cert.pem -key-file key.pem 192.168.1.10 localhost
```

```powershell
$env:HOST="0.0.0.0"; $env:TLS_CERT="cert.pem"; $env:TLS_KEY="key.pem"; npm start
```

Máy nhân viên phải cài chứng chỉ gốc của mkcert (xem thư mục `mkcert -CAROOT`). Cho phép cổng 3000 trong Windows Firewall khi được hỏi. Không mở thẳng ra Internet.
