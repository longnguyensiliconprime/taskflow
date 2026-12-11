# TaskFlow

Ứng dụng Kanban nhiều workspace với phân quyền Owner / Admin / Member / Viewer, cộng tác real-time, đính kèm tệp, khôi phục tài khoản, webhook, API token cá nhân, audit log và giao diện tiếng Việt / tiếng Anh.

- `apps/api`: NestJS 11 + Prisma 6 (PostgreSQL), Redis (rate limit, hàng đợi BullMQ, adapter Socket.IO), JWT + refresh cookie, Swagger.
- `apps/web`: React 19 + TypeScript + Vite 7, TanStack Query, dnd-kit, React Hook Form + Zod, Tailwind 4, react-i18next, socket.io-client.

Kế hoạch, ma trận quyền, phân tích rủi ro và kết quả tự review bảo mật của vòng 2: [PLAN.md](PLAN.md).

## Yêu cầu

- Node.js 22+ (đã chạy với Node 26) và npm 11.
- PostgreSQL, Redis và Mailpit (hộp thư giả cho dev) cài bằng Homebrew:

```bash
brew install postgresql@18 redis mailpit
brew services start postgresql@18
brew services start redis
brew services start mailpit      # SMTP :1025, giao diện xem thư http://localhost:8025
```

Trên máy dev hiện tại, `postgresql@18` chạy ở **cổng 5440** (đã sửa `port = 5440` trong `/opt/homebrew/var/postgresql@18/postgresql.conf`) vì các cổng 5432–5434 đã có Postgres khác dùng. Nếu máy bạn dùng cổng mặc định 5432 thì sửa URL trong `apps/api/.env`.

## Cài đặt

```bash
npm install
```

Không cần tạo database hay chạy migration bằng tay: lệnh chạy và lệnh test tự làm việc đó.

## Chạy dev: một lệnh

```bash
npm run dev
```

Lệnh này:

1. Tạo `apps/api/.env` từ `.env.example` nếu chưa có (kèm JWT secret ngẫu nhiên). Bạn cần sửa `USER` trong `DATABASE_URL` cho đúng máy mình.
2. Kiểm tra PostgreSQL, Redis (bắt buộc) và Mailpit (không bắt buộc, thiếu thì email không gửi được), báo lệnh khởi động nếu thiếu.
3. Tạo database nếu chưa có, áp migration (`prisma migrate deploy`), sinh Prisma Client.
4. Chạy API và web song song.

- Web: http://localhost:5173 (Vite proxy `/api` và WebSocket `/socket.io` sang API).
- API: http://localhost:3000/api, Swagger: http://localhost:3000/api/docs
- Email (xác thực, đặt lại mật khẩu, cảnh báo khóa tài khoản): http://localhost:8025

### Dữ liệu demo

Khi API đang chạy, tạo 4 tài khoản mẫu (mật khẩu chung `TaskFlow@2026`, email đã xác thực) cùng 2 workspace, 4 board, thẻ, bình luận:

```bash
npm run seed:demo -w apps/api
```

| Email | Vai trò trong "TaskFlow Demo" | Vai trò trong "Nhóm Thiết Kế" |
| --- | --- | --- |
| owner@taskflow.local | Owner | Member |
| admin@taskflow.local | Admin | Owner |
| member@taskflow.local | Member | – |
| viewer@taskflow.local | Viewer | Viewer |

Chạy lại lệnh khi dữ liệu đã có thì script bỏ qua. Chỉ dùng cho môi trường dev.

### Bản build

```bash
npm run build
npm run db:migrate
npm run start -w apps/api        # API từ dist/
npm run preview -w apps/web      # hoặc phục vụ apps/web/dist sau reverse proxy cùng origin với /api và /socket.io
```

## Kiểm thử: một lệnh

```bash
npm test
```

Chạy lần lượt:

- **Jest + Supertest** cho API (`npm run test:api`): dùng `TEST_DATABASE_URL`, tự tạo DB và áp migration, xóa dữ liệu giữa các test. Mỗi endpoint mới có ít nhất một test quyền âm.
- **Playwright** (`npm run test:e2e`): tự dựng API riêng ở cổng 3100 (database `taskflow_e2e`, Redis DB 1, thư mục upload tạm) và Vite ở cổng 5174, nên không đụng dữ liệu dev và chạy được song song với `npm run dev`. Test đọc email từ Mailpit, nên Mailpit phải đang chạy.

Playwright mặc định dùng Google Chrome đã cài trên máy (`channel: 'chrome'`). Muốn dùng Chromium của Playwright thì chạy `npx playwright install chromium` rồi đặt `PW_CHANNEL=` (rỗng).

## Biến môi trường (`apps/api/.env`)

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `DATABASE_URL` | | Postgres cho app |
| `TEST_DATABASE_URL` | | Postgres cho Jest (bị xóa dữ liệu mỗi lần chạy test) |
| `REDIS_URL` | | Redis cho rate limit, hàng đợi webhook, real-time nhiều instance |
| `JWT_ACCESS_SECRET` | | Secret ký access token |
| `ENCRYPTION_KEY` | suy ra từ JWT secret | 32 byte base64 để mã hóa secret webhook khi lưu (`openssl rand -base64 32`) |
| `PORT` | 3000 | Cổng API |
| `WEB_ORIGIN` | | Origin frontend cho CORS và Socket.IO |
| `APP_URL` | `WEB_ORIGIN` | URL gốc trong link email |
| `UPLOAD_DIR` | `storage/uploads` | Thư mục lưu tệp đính kèm (không commit) |
| `MAX_FILE_MB` | 10 | Giới hạn mỗi tệp |
| `WORKSPACE_QUOTA_MB` | 500 | Hạn mức dung lượng mỗi workspace |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Mailpit `localhost:1025` | Gửi email |
| `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES` | 5, 15 | Khóa đăng nhập tạm thời sau N lần sai liên tiếp |
| `WEBHOOK_ALLOW_PRIVATE` | `false` | Chỉ bật khi dev/test: cho webhook gọi localhost / mạng nội bộ |

## Tính năng

### Vòng 1

- **Tài khoản**: đăng ký, đăng nhập, đổi mật khẩu (thu hồi các phiên khác), xem và thu hồi phiên. Access token ngắn hạn trong bộ nhớ; refresh token xoay vòng trong cookie `httpOnly`, `SameSite=Strict`, phát hiện dùng lại token cũ.
- **Workspace**: tạo, đổi tên, xóa (Owner), link mời với vai trò, hạn dùng và số lượt; đổi vai trò, xóa thành viên, rời workspace, chuyển quyền Owner.
- **Board**: riêng tư hoặc cả workspace; kéo thả thẻ và cột (chuột, cảm ứng, bàn phím).
- **Thẻ**: mô tả Markdown (lọc bằng DOMPurify), người phụ trách, hạn, độ ưu tiên, bình luận, lưu trữ / khôi phục, xóa.
- **Audit log**: thay đổi dữ liệu và sự kiện bảo mật; Owner/Admin xem và lọc.
- **Responsive**: desktop và tablet đầy đủ; điện thoại xem và sửa cơ bản.

### Vòng 2

- **Khôi phục tài khoản**
  - Quên mật khẩu: luôn trả cùng một phản hồi để không lộ email nào tồn tại; mỗi tài khoản chỉ nhận tối đa một email đặt lại mỗi phút. Link đặt lại hết hạn sau 1 giờ, chỉ dùng được một lần, chỉ lưu hash. Đặt lại xong thì thu hồi mọi phiên.
  - Xác thực email: tài khoản mới chưa xác thực vẫn đăng nhập và xem được, nhưng không tạo workspace, nhận lời mời hay tạo API token được cho tới khi bấm link trong email. Tài khoản cũ được coi là đã xác thực. Có banner nhắc và nút gửi lại.
  - Khóa đăng nhập 15 phút sau 5 lần sai liên tiếp (lượt thử được giữ chỗ nguyên tử trước khi kiểm mật khẩu, nên gửi song song cũng không vượt giới hạn), gửi email cảnh báo, ghi audit. Đặt lại mật khẩu sẽ mở khóa.
  - "Đăng xuất khỏi các thiết bị khác" trong trang tài khoản; thiết bị bị đăng xuất mất kết nối real-time ngay.
- **Đính kèm**: tải lên trong thẻ (tối đa 10 MB/tệp, 500 MB/workspace), xem trước ảnh và PDF, tải về, xóa. Kiểu tệp xác định từ nội dung chứ không tin phần mở rộng; tệp luôn trả kèm `X-Content-Type-Options: nosniff` và CSP chặn script; tên tệp lưu trên đĩa là ID ngẫu nhiên. Thẻ hiện số tệp đính kèm.
- **Real-time** (Socket.IO): thay đổi thẻ, cột, bình luận, đính kèm hiện ngay cho người khác đang mở board; danh sách người đang xem (presence); trạng thái kết nối; tự đồng bộ lại khi mạng có lại. Xung đột sửa cùng thẻ: người lưu sau thắng, người bị ghi đè nhận thông báo. Người bị xóa khỏi workspace hoặc mất quyền xem board bị đẩy khỏi phòng ngay.
- **Webhook** (Owner/Admin, trang "Webhook" của workspace): chọn sự kiện (`card.*`, `comment.*`, `member.*`, `attachment.*`), ký HMAC-SHA256, thử lại tối đa 5 lần với backoff, xem lịch sử gửi, gửi lại, gửi thử, xoay secret, bật/tắt. URL trỏ vào localhost / mạng nội bộ / metadata cloud bị chặn (kiểm tra lại IP lúc gửi để chống DNS rebinding), không theo redirect.
- **API token cá nhân** (trang tài khoản): phạm vi chỉ đọc hoặc đọc-ghi, có hạn dùng, chỉ hiện một lần lúc tạo (tiền tố `tfp_`), lưu dạng hash, thu hồi được. Quyền thực tế = min(phạm vi token, vai trò hiện tại trong workspace). Token không dùng được cho các route bảo mật của tài khoản (`/me/password`, `/me/sessions`, `/me/tokens`, `/me/security-events`...), quản lý webhook, xóa workspace, chuyển Owner, và không kết nối được real-time. Đổi hoặc đặt lại mật khẩu sẽ thu hồi mọi API token.

### Gọi API bằng token

```bash
curl -H "Authorization: Bearer tfp_..." http://localhost:3000/api/workspaces
```

### Xác minh chữ ký webhook

Mỗi request có header `X-TaskFlow-Event`, `X-TaskFlow-Delivery` và `X-TaskFlow-Signature: t=<unix giây>,v1=<hex>`, trong đó `v1 = HMAC_SHA256(secret, "<t>.<raw body>")`.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret, header, rawBody) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // chống phát lại
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return v1.length === expected.length && timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}
```

## Phân quyền tóm tắt

| Quyền | Owner | Admin | Member | Viewer |
| --- | :-: | :-: | :-: | :-: |
| Xem board công khai trong workspace | ✓ | ✓ | ✓ | ✓ |
| Xem mọi board riêng tư | ✓ | ✓ | chỉ board mình tạo | |
| Tạo / sửa / di chuyển thẻ và cột, bình luận | ✓ | ✓ | ✓ | |
| Tạo board | ✓ | ✓ | ✓ | |
| Sửa / xóa board | ✓ | ✓ | board mình tạo | |
| Xóa thẻ | ✓ | ✓ | thẻ mình tạo, hoặc trên board mình tạo | |
| Xem, tải về tệp đính kèm | ✓ | ✓ | ✓ | ✓ |
| Tải lên tệp, xóa tệp của mình | ✓ | ✓ | ✓ | |
| Xóa tệp của người khác | ✓ | ✓ | | |
| Quản lý webhook | ✓ | ✓ | | |
| Đổi tên workspace, mời, đổi vai trò, xóa thành viên | ✓ | ✓ (chỉ với Member/Viewer) | | |
| Xem audit log | ✓ | ✓ | | |
| Xóa workspace, chuyển Owner | ✓ | | | |

Người không phải thành viên nhận 404 thay vì 403 để không lộ sự tồn tại của tài nguyên. Chi tiết từng endpoint mới xem [PLAN.md](PLAN.md#ma-trận-quyền-cho-tính-năng-mới).

## Giới hạn đã biết

- Tệp đính kèm lưu trên đĩa của máy chạy API; chạy nhiều instance thì cần thư mục dùng chung hoặc đổi sang object storage.
- Không quét virus cho tệp tải lên.
- Kẻ xấu có thể cố tình nhập sai mật khẩu để khóa tạm thời tài khoản người khác; khóa chỉ kéo dài 15 phút và đặt lại mật khẩu sẽ mở khóa.
