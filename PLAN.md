# TaskFlow vòng 2: kế hoạch triển khai

Phạm vi: đính kèm tệp, cập nhật real-time, khôi phục và bảo vệ tài khoản, webhook, API token cá nhân. Giữ nguyên mọi tính năng, vai trò và ràng buộc của vòng 1. Mọi thay đổi database đi qua migration Prisma mới.

## Quyết định đã chốt với người dùng

| Chủ đề | Quyết định |
| --- | --- |
| Email chưa xác thực | Đăng nhập được nhưng không được ghi: không tạo workspace, không nhận lời mời, không tạo API token. Tài khoản đã có trước vòng 2 được coi là đã xác thực. |
| Giới hạn tệp | 10 MB mỗi tệp, 500 MB mỗi workspace (đổi được qua biến môi trường). |
| Xung đột chỉnh sửa | Người lưu sau thắng. Cả người ghi đè lẫn người bị ghi đè đều được báo. |
| Môi trường | Mailpit cài qua Homebrew; commit theo phần và push lên `main` khi mọi test pass. |

## Các bước

1. **Migration**
   - `User`: `emailVerifiedAt`, `failedLoginCount`, `lockedUntil`. Tài khoản cũ được đặt `emailVerifiedAt = createdAt`.
   - `EmailToken`: loại (xác thực, đặt lại mật khẩu), hash token, hạn, `usedAt`.
   - `Attachment`: thẻ, board, workspace, người tải lên, tên, loại MIME, kích thước, khóa lưu trữ.
   - `Card`: `version`, `editMeta` (trường nào do ai sửa ở version nào).
   - `Webhook`, `WebhookDelivery`, `ApiToken`.
2. **Hạ tầng**
   - `JobsService` bọc BullMQ: có Redis thì đưa job vào hàng đợi và thử lại; không có Redis (Jest) thì chạy ngay trong tiến trình.
   - `MailService` dùng Nodemailer + SMTP (Mailpit ở local). Trong test, email được giữ trong bộ nhớ để đọc token.
   - `DomainEvents`: sau khi transaction commit, một lệnh `publish` phát sự kiện tới cả real-time lẫn webhook.
3. **Tài khoản**: xác thực email khi đăng ký và gửi lại email; quên mật khẩu và đặt lại; khóa tạm sau nhiều lần đăng nhập sai; thêm sự kiện audit.
4. **Đính kèm**: tải lên nhiều tệp, danh sách, tải về hoặc xem trước, xóa; kiểm tra loại tệp và quota; dọn tệp khi xóa thẻ, cột, board, workspace.
5. **Real-time**: Socket.IO gateway với Redis adapter; xác thực khi kết nối và khi vào board; presence; sự kiện cho thẻ, cột, bình luận, tệp; version và thông báo ghi đè; tự kết nối lại rồi đồng bộ lại toàn bộ board.
6. **Webhook**: CRUD, chọn sự kiện, secret chỉ hiện một lần (lưu mã hóa AES-256-GCM), chữ ký HMAC-SHA256 có timestamp, thử lại tối đa 5 lần theo backoff, lịch sử gửi, gửi lại thủ công, gửi thử (ping), bật/tắt.
7. **API token**: tạo (tên, phạm vi, hạn), hiện token một lần, danh sách, thu hồi; xác thực `Authorization: Bearer tfp_…`.
8. **Frontend**:
   - Trang quên/đặt lại mật khẩu, xác thực email; banner nhắc xác thực; thông báo khóa tài khoản.
   - Mục API token trong trang tài khoản.
   - Trang webhook trong workspace.
   - Đính kèm trong modal thẻ.
   - Real-time trên board: presence, trạng thái kết nối, thông báo ghi đè.
   - i18n tiếng Việt và tiếng Anh cho mọi phần mới.
9. **Test**:
   - Jest + Supertest cho mọi endpoint mới, mỗi endpoint có ít nhất một test âm về phân quyền.
   - Test Socket.IO bằng `socket.io-client`.
   - Playwright cho luồng chính mới; email đọc qua API của Mailpit.
10. **Một lệnh chạy, một lệnh test**:
    - `npm run dev` kiểm tra Postgres, Redis và Mailpit, chạy migration, rồi khởi động API và web.
    - `npm test` chạy Jest rồi Playwright. Playwright tự khởi động server riêng trên database `taskflow_e2e`.
11. **Tự review bảo mật** toàn bộ phần thay đổi và sửa những gì tìm thấy. Cập nhật README, commit, push.

## Ma trận quyền cho tính năng mới

Ký hiệu: ✓ được phép · ✗ bị từ chối (403) · 404 khi không phải thành viên workspace hoặc không xem được board riêng tư.

### Đính kèm (theo board mà người dùng xem được)

| Hành động | Owner | Admin | Member | Viewer | Ngoài workspace |
| --- | :-: | :-: | :-: | :-: | :-: |
| Xem danh sách, tải về, xem trước | ✓ | ✓ | ✓ | ✓ | 404 |
| Tải lên | ✓ | ✓ | ✓ | ✗ | 404 |
| Xóa tệp của mình | ✓ | ✓ | ✓ | ✗ | 404 |
| Xóa tệp của người khác | ✓ | ✓ | ✗ | ✗ | 404 |
| Board riêng tư không xem được | 404 cho mọi hành động | | | | |

### Real-time

| Hành động | Owner | Admin | Member | Viewer | Ngoài workspace |
| --- | :-: | :-: | :-: | :-: | :-: |
| Kết nối socket | Cần access token hợp lệ (API token không dùng được) | | | | |
| Vào phòng board, nhận sự kiện, presence | ✓ mọi board | ✓ mọi board | board xem được | board xem được | từ chối |
| Mất quyền (bị xóa, đổi visibility) | Bị đẩy khỏi phòng ngay | | | | |

### Webhook (theo workspace)

| Hành động | Owner | Admin | Member | Viewer | Ngoài workspace |
| --- | :-: | :-: | :-: | :-: | :-: |
| Xem danh sách, lịch sử gửi | ✓ | ✓ | ✗ | ✗ | 404 |
| Tạo, sửa, bật/tắt, xóa, xoay secret | ✓ | ✓ | ✗ | ✗ | 404 |
| Gửi lại, gửi thử | ✓ | ✓ | ✗ | ✗ | 404 |

### API token (cá nhân)

| Hành động | Owner | Admin | Member | Viewer | Người khác |
| --- | :-: | :-: | :-: | :-: | :-: |
| Tạo token cho chính mình | ✓ | ✓ | ✓ | ✓ (chỉ đọc nếu không là Member trở lên ở workspace nào) | — |
| Xem danh sách, thu hồi token của mình | ✓ | ✓ | ✓ | ✓ | 404 với token của người khác |
| Quyền khi gọi API | min(phạm vi token, vai trò hiện tại trong workspace). Token chỉ đọc chỉ gọi được GET. | | | | |
| Dùng token cho `/me` (sửa hồ sơ), `/me/password`, `/me/sessions*`, `/me/tokens*`, `/me/verify-email/*`, `/me/security-events`, mọi route webhook, xóa workspace, chuyển Owner | ✗ (403 `API_TOKEN_NOT_ALLOWED`); socket từ chối kết nối | | | | |

### Tài khoản

| Hành động | Ai |
| --- | --- |
| Quên mật khẩu, đặt lại bằng link | Công khai; luôn trả 204, không tiết lộ email có tồn tại hay không |
| Xác thực email bằng link | Công khai, dùng token |
| Gửi lại email xác thực | Người dùng đã đăng nhập, chưa xác thực |

## Rủi ro bảo mật chính và cách giảm

| # | Rủi ro | Biện pháp |
| --- | --- | --- |
| 1 | Tải lên tệp độc (HTML/SVG có script, giả đuôi) | Danh sách loại tệp cho phép; kiểm tra magic bytes thay vì tin `Content-Type`; chặn SVG/HTML. Tải về với `Content-Disposition: attachment`, `nosniff` và CSP `sandbox`; tên tệp lưu trên đĩa là UUID. |
| 2 | Path traversal qua tên tệp | Không dùng tên người dùng đặt làm đường dẫn; khóa lưu trữ do server sinh; kiểm tra đường dẫn cuối nằm trong thư mục lưu trữ. |
| 3 | Lộ tệp của board riêng tư (IDOR) | Mọi thao tác tải về đều kiểm tra quyền xem board hiện tại; không có URL công khai; frontend tải bằng Bearer token. |
| 4 | Vượt quota do tải lên song song | Khóa dòng workspace khi tính và ghi dung lượng trong cùng transaction. |
| 5 | Socket nghe trộm board không được phép | Xác thực JWT và phiên khi kết nối; kiểm tra quyền mỗi lần vào phòng; ngắt kết nối khi access token hết hạn; đẩy khỏi phòng khi mất quyền. Payload sự kiện tối thiểu, client tải lại dữ liệu qua REST có kiểm quyền. |
| 6 | SSRF qua URL webhook | Chỉ `http(s)`; chặn IP nội bộ, loopback, link-local, metadata (kiểm tra cả IP đã phân giải lúc gửi, chống DNS rebinding); không theo redirect; timeout 5 giây; giới hạn kích thước phản hồi. Local dev bật `WEBHOOK_ALLOW_PRIVATE=true`. |
| 7 | Giả mạo hoặc phát lại webhook | Chữ ký HMAC-SHA256 trên `timestamp.body`; secret riêng mỗi webhook, mã hóa khi lưu, chỉ hiện một lần, có thể xoay. |
| 8 | Lộ hoặc lạm dụng API token | Chỉ lưu SHA-256; có tiền tố để nhận diện; bắt buộc có hạn (tối đa 1 năm); thu hồi ngay; phạm vi chỉ đọc; quyền không vượt vai trò hiện tại; không dùng được cho quản lý tài khoản và token. |
| 9 | Dò email và chiếm tài khoản qua quên mật khẩu | Phản hồi giống nhau cho mọi email; token ngẫu nhiên 256 bit, chỉ lưu hash, hết hạn sau 1 giờ, dùng một lần; đặt lại xong thì thu hồi mọi phiên; giới hạn tần suất. |
| 10 | Brute force mật khẩu | Khóa 15 phút sau 5 lần sai liên tiếp, gửi email thông báo, ghi audit; vẫn giữ giới hạn tần suất theo IP. Rủi ro còn lại: kẻ xấu có thể cố tình khóa tài khoản người khác. Khóa chỉ là tạm thời và đặt lại mật khẩu sẽ mở khóa. |
| 11 | Email chứa link độc hoặc header injection | Link dựng từ `APP_URL` cấu hình phía server, không lấy từ header request; Nodemailer tự xử lý header. |
| 12 | XSS từ tên tệp hoặc dữ liệu sự kiện | React tự escape; không render HTML thô. |
| 13 | Dữ liệu cũ đè dữ liệu mới khi sửa đồng thời | `version` và `editMeta` trên thẻ; board vẫn bị khóa dòng khi sắp xếp; người dùng được báo khi bị ghi đè. |

## Kết quả tự review bảo mật (sau khi làm xong)

Review toàn bộ thay đổi vòng 2 (backend + frontend). Không có lỗi mức nghiêm trọng/cao. Đã sửa:

| # | Mức | Vấn đề | Cách sửa | Test |
| --- | --- | --- | --- | --- |
| 1 | Trung bình | API token sống sót sau khi đặt lại / đổi mật khẩu, nên kẻ chiếm phiên có thể giữ quyền truy cập | Đặt lại và đổi mật khẩu thu hồi mọi API token | `tokens.spec`: token trả 401 sau đổi / đặt lại mật khẩu |
| 2 | Trung bình | Khóa đăng nhập bị vượt bằng request song song (kiểm khóa trước khi băm mật khẩu) | Giữ chỗ lượt thử bằng UPDATE có điều kiện trước khi kiểm mật khẩu | `account.spec`: 12 request song song chỉ được 5 lượt thử |
| 3 | Trung bình | Endpoint webhook trả dữ liệu nhỏ giọt giữ worker vô thời hạn (timeout chỉ là idle) | Hạn chót tổng 5 giây cho cả request | `webhooks.spec`: server nhỏ giọt bị cắt đúng hạn |
| 4 | Thấp–TB | Multer ghi tệp ra đĩa trước khi kiểm quyền thẻ | Guard kiểm quyền sửa thẻ chạy trước Multer; giới hạn 30 lần tải lên/phút | `attachments.spec`: người ngoài / Viewer tải lên không tạo tệp tạm |
| 5 | Thấp | API token dùng được cho webhook, xóa workspace, chuyển Owner, lịch sử bảo mật | Thêm `NoApiToken` cho các route đó | `tokens.spec`, `webhooks.spec` |
| 6 | Thấp | Quên mật khẩu có thể spam email và liên tục hủy link của chủ tài khoản | Cooldown 60 giây mỗi tài khoản, im lặng (vẫn 204) | `account.spec` |
| 7 | Thấp | URL webhook là IP thô chỉ được kiểm khi lưu (Node bỏ qua `lookup` với IP) | Kiểm lại IP thô ngay lúc gửi | `webhooks.spec` |
| 8 | Thấp | Tên hiển thị do người đăng ký tự đặt xuất hiện trong email xác thực gửi tới địa chỉ bất kỳ | Bỏ tên khỏi email xác thực | — |

Rủi ro còn lại, chấp nhận: kẻ biết email có thể cố tình nhập sai để khóa tạm tài khoản người khác (tối đa 15 phút mỗi lần, đặt lại mật khẩu sẽ mở khóa); tạo API token không đòi nhập lại mật khẩu (giảm nhẹ bằng việc thu hồi token khi đổi / đặt lại mật khẩu và ghi audit).
