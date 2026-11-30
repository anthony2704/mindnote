# Dịch vụ tài khoản MindNote

API tùy chọn cho extension MindNote 0.3. Chế độ lưu ghi chú trên máy hoạt động ngay cả khi API không chạy.

## Chạy thử

Từ thư mục gốc dự án, dùng Node.js 22.13 trở lên:

```powershell
npm.cmd run server
```

Máy chủ lắng nghe tại `http://127.0.0.1:8787`; cơ sở dữ liệu lưu tại `server/data/mindnote.sqlite`. Giữ cửa sổ đang chạy, tải lại extension, rồi đăng ký trong **Cài đặt → Tài khoản**. Không cần thư viện hay khóa dịch vụ ngoài. Email hiện chỉ là định danh đăng nhập, chưa gửi xác minh hoặc khôi phục mật khẩu.

## Cấu hình triển khai

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `HOST` | `127.0.0.1` | Giao diện mạng lắng nghe |
| `PORT` | `8787` | Cổng HTTP nội bộ |
| `MINDNOTE_DB_PATH` | `server/data/mindnote.sqlite` | Đường dẫn cơ sở dữ liệu trên vùng lưu bền vững |
| `MINDNOTE_ALLOWED_ORIGINS` | Các origin extension hợp lệ trong chế độ phát triển | Danh sách origin chính xác, phân cách bằng dấu phẩy |
| `NODE_ENV` | Không đặt | Khi là `production`, bắt buộc khai báo allowlist origin |

Để đưa tính năng tài khoản tới người dùng khác, cần triển khai API lên máy chủ có **HTTPS** và đĩa bền vững cho SQLite, sau đó:

1. Đặt `ACCOUNT_API_BASE` trong `config.js` thành URL HTTPS của API. Đây là cấu hình phát hành, không bắt người dùng nhập URL.
2. Khai báo origin HTTPS đó trong `optional_host_permissions` của `manifest.json` (bản 0.3 còn có khả năng xin quyền HTTP(S) cho nút nổi theo từng website). Giữ quyền tùy chọn để chế độ khách không yêu cầu kết nối dịch vụ.
3. Đặt `NODE_ENV=production` và `MINDNOTE_ALLOWED_ORIGINS=chrome-extension://EXTENSION_ID_THUC_TE` tương ứng ID bản phát hành. Bản tải qua cửa hàng có ID ổn định; bản unpacked có thể khác ID khi đổi thư mục.
4. Dùng proxy HTTPS trước HTTP nội bộ và cơ chế sao lưu cơ sở dữ liệu. Dự án chưa cấu hình hay triển khai nhà cung cấp hosting cụ thể.
5. Chạy kiểm thử, đóng gói lại extension bằng `npm.cmd run package`, và cập nhật thông tin lưu trữ/quyền riêng tư phù hợp với nơi triển khai thực tế.

Vùng `server/data/` và các tệp SQLite không được đưa vào Git hay gói extension. Triển khai cần giữ cả các module `lib/model.js` và `lib/sync.js` vì máy chủ dùng chung kiểm tra dữ liệu với extension. Chưa có email xác minh, khôi phục mật khẩu hay mã hóa đầu cuối; đây là các giới hạn của bản thử tài khoản hiện tại.

## API

Tất cả body dùng `application/json`. Đăng nhập/đăng ký trả token một lần; request cần xác thực gửi `Authorization: Bearer TOKEN`. Không dùng cookie. Phản hồi không cache.

| Đường dẫn | Phương thức | Chức năng |
|---|---|---|
| `/health` | GET | Kiểm tra máy chủ |
| `/v1/auth/register` | POST | `{email,password}` → tài khoản và phiên đăng nhập |
| `/v1/auth/login` | POST | `{email,password}` → phiên mới |
| `/v1/auth/me` | GET | Thông tin phiên hiện tại |
| `/v1/auth/logout` | POST | Thu hồi phiên hiện tại |
| `/v1/sync` | POST | Nhận thay đổi và trả toàn bộ snapshot của đúng tài khoản |

Mật khẩu từ 10–128 ký tự được băm bằng scrypt với salt ngẫu nhiên. Token ngẫu nhiên được lưu dưới dạng SHA-256, có hạn 30 ngày. Máy chủ có giới hạn tần suất yêu cầu; mỗi batch đồng bộ tối đa 20 thay đổi và 3 MiB, mỗi tài khoản tối đa 20 MiB nội dung ghi chú và 10.000 bản ghi gồm bản xóa.

Mỗi thay đổi gồm `id`, `revision` cơ sở, `mutationId`, `deleted` và trường `note` khi chưa xóa. Máy chủ tự xác định chủ dữ liệu bằng phiên, không dùng `userId` do client gửi. Mỗi note có revision riêng. Mutation lặp được xử lý idempotent khi còn là mutation cuối của bản ghi; thay đổi dựa trên revision cũ được báo xung đột và không ghi đè. Bản xóa được giữ để thiết bị cũ không tự khôi phục dữ liệu đã xóa.

Toàn bộ batch được kiểm tra trước khi ghi trong transaction. Phản hồi gồm `{ok:true,records,conflicts}`, trong đó `records` là snapshot đầy đủ gồm cả bản xóa; client giữ bản sửa xung đột thành ghi chú riêng. Client giới hạn batch theo cả số lượng và dung lượng UTF-8, giữ bản sửa phát sinh khi request đang chạy, và không áp phản hồi cũ sau khi đổi tài khoản. Bản 0.3 đồng bộ thêm `content` (cây định dạng cho phép) và `anchor` (đoạn gốc và ngữ cảnh). Cần cập nhật và khởi động lại cả máy chủ khi nâng extension để định dạng không bị máy chủ cũ bỏ qua.
