# ZaloHub: hộp thư chung cho nhiều tài khoản Zalo

## Chạy

Cần Node.js 20 trở lên. Cài thư viện một lần bằng `npm ci --ignore-scripts` (`chay.bat` tự làm việc này).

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

## Kết nối Zalo bằng mã QR

Quản trị → Tài khoản Zalo → Thêm tài khoản → **Kết nối bằng QR**, quét bằng Zalo trên điện thoại rồi xác nhận.

**Rủi ro:** web dùng thư viện không chính thức [zca-js](https://npmjs.com/package/zca-js), giả lập Zalo Web. Zalo có thể khóa hoặc cấm tài khoản, có thể không lấy lại được. Nên thử trước bằng số phụ.

- Đừng mở Zalo Web cho tài khoản đã kết nối, phiên trên ZaloHub sẽ bị ngắt. Ứng dụng trên điện thoại vẫn dùng bình thường.
- Chỉ hỗ trợ tin chữ giữa hai người. Ảnh, tệp, sticker hiện thành dòng nhắc. Không có tin nhóm.
- Mọi tin 1-1 đến tài khoản đó (kể cả bạn bè, người thân) đều hiện cho nhân viên được phân công. Nên dùng số riêng cho bán hàng.
- Tin đến trong lúc máy chủ tắt hoặc mất kết nối không được tải bù.
- Phiên đăng nhập lưu ở `data/zalo/`. Ai có các file này dùng được tài khoản Zalo của bạn, đừng chia sẻ.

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

## Nối qua điện thoại Android (không đăng nhập Zalo thêm lần nào)

App trong thư mục `android/` đọc thông báo Zalo trên điện thoại và trả lời bằng nút "Trả lời" của thông báo, nên không đá phiên Zalo Web của phần mềm khác.

1. Lấy APK: trên GitHub mở **Actions → Đóng gói APK → Run workflow**, tải file `zalohub-apk`, cài lên điện thoại.
2. Chạy máy chủ cho điện thoại truy cập được (xem phần "Cho nhiều máy").
3. Quản trị → Tài khoản Zalo → **Nối điện thoại**, chép địa chỉ và khóa vào app.
4. Trong app: lưu, cho phép đọc thông báo, tắt tiết kiệm pin cho app.

Giới hạn: chỉ tin chữ, không có lịch sử cũ; khách trùng tên chỉ tách được khi Zalo gắn mã hội thoại vào thông báo; khi điện thoại đang mở đúng khung chat thì không có thông báo; chỉ trả lời được khách đã nhắn kể từ khi app chạy.
