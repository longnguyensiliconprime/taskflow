# TaskFlow

Ứng dụng Kanban nhiều workspace với phân quyền Owner / Admin / Member / Viewer, phiên đăng nhập, link mời, audit log và giao diện tiếng Việt / tiếng Anh.

- `apps/api`: NestJS 11 + Prisma 6 (PostgreSQL), Redis cho rate limit, JWT + refresh cookie, Swagger.
- `apps/web`: React 19 + TypeScript + Vite 7, TanStack Query, dnd-kit, React Hook Form + Zod, Tailwind 4, react-i18next.

## Yêu cầu

- Node.js 22+ (đã chạy với Node 26) và npm 11.
- PostgreSQL và Redis cài bằng Homebrew:

```bash
brew install postgresql@18 redis
brew services start postgresql@18
brew services start redis
```

Trên máy dev hiện tại, `postgresql@18` chạy ở **cổng 5440** (đã sửa `port = 5440` trong `/opt/homebrew/var/postgresql@18/postgresql.conf`) vì các cổng 5432–5434 đã có Postgres khác dùng. Nếu máy bạn dùng cổng mặc định 5432 thì chỉ cần sửa URL trong `.env`.

Tạo hai database (một cho chạy app, một cho test):

```bash
createdb -p 5440 taskflow
createdb -p 5440 taskflow_test
```

## Cài đặt

```bash
npm install
cp apps/api/.env.example apps/api/.env   # rồi sửa USER, JWT_ACCESS_SECRET
npm run db:migrate                       # áp migration vào DB chính
```

Tạo secret ngẫu nhiên: `openssl rand -base64 48`.

Biến môi trường (`apps/api/.env`):

| Biến | Ý nghĩa |
| --- | --- |
| `DATABASE_URL` | Postgres cho app |
| `TEST_DATABASE_URL` | Postgres cho Jest (bị xóa dữ liệu mỗi lần chạy test) |
| `REDIS_URL` | Redis cho rate limit; bỏ trống thì dùng bộ nhớ trong |
| `JWT_ACCESS_SECRET` | Secret ký access token |
| `PORT` | Cổng API (mặc định 3000) |
| `WEB_ORIGIN` | Origin frontend cho CORS |

## Chạy dev

```bash
npm run dev
```

- Web: http://localhost:5173 (Vite proxy `/api` sang API).
- API: http://localhost:3000/api
- Swagger: http://localhost:3000/api/docs

### Dữ liệu demo

Khi API đang chạy, tạo 4 tài khoản mẫu (mật khẩu chung `TaskFlow@2026`) cùng 2 workspace, 4 board, thẻ, bình luận:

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

Chạy bản build:

```bash
npm run build
npm run start -w apps/api        # API từ dist/
npm run preview -w apps/web      # hoặc phục vụ apps/web/dist sau reverse proxy cùng origin với /api
```

## Kiểm thử

```bash
npm test          # Jest + Supertest cho API (dùng TEST_DATABASE_URL, tự chạy migrate)
npm run test:e2e  # Playwright: desktop, tablet, phone
```

E2E cần API (cổng 3000) và Vite (cổng 5173) đang chạy, ví dụ bằng `npm run dev`. Playwright mặc định dùng Google Chrome đã cài trên máy (`channel: 'chrome'`). Muốn dùng Chromium của Playwright thì chạy `npx playwright install chromium` rồi đặt `PW_CHANNEL=` (rỗng).

## Tính năng chính

- **Tài khoản**: đăng ký, đăng nhập, đổi mật khẩu (thu hồi các phiên khác), xem và thu hồi phiên. Access token ngắn hạn trong bộ nhớ; refresh token xoay vòng trong cookie `httpOnly`, `SameSite=Strict`, phát hiện dùng lại token cũ.
- **Workspace**: tạo, đổi tên, xóa (Owner), link mời có thể sao chép với vai trò, hạn dùng và số lượt; đổi vai trò, xóa thành viên, rời workspace, chuyển quyền Owner. Mỗi workspace có đúng một Owner (ràng buộc unique một phần trong DB).
- **Board**: riêng tư hoặc cả workspace; kéo thả thẻ và cột (chuột, cảm ứng, bàn phím).
- **Thẻ**: mô tả Markdown (đã lọc bằng DOMPurify), người phụ trách, hạn, độ ưu tiên, bình luận, lưu trữ / khôi phục, xóa.
- **Audit log**: ghi thay đổi dữ liệu và sự kiện bảo mật; Owner/Admin xem và lọc theo loại, hành động, người thực hiện, thời gian.
- **Responsive**: desktop và tablet đầy đủ; điện thoại xem và sửa cơ bản.

## Phân quyền tóm tắt

| Quyền | Owner | Admin | Member | Viewer |
| --- | :-: | :-: | :-: | :-: |
| Xem board công khai trong workspace | ✓ | ✓ | ✓ | ✓ |
| Xem mọi board riêng tư | ✓ | ✓ | chỉ board mình tạo | |
| Tạo / sửa / di chuyển thẻ và cột, bình luận | ✓ | ✓ | ✓ | |
| Tạo board | ✓ | ✓ | ✓ | |
| Sửa / xóa board | ✓ | ✓ | board mình tạo | |
| Xóa thẻ | ✓ | ✓ | thẻ mình tạo, hoặc trên board mình tạo | |
| Đổi tên workspace, mời, đổi vai trò, xóa thành viên | ✓ | ✓ (chỉ với Member/Viewer) | | |
| Xem audit log | ✓ | ✓ | | |
| Xóa workspace, chuyển Owner | ✓ | | | |

Người không phải thành viên nhận 404 thay vì 403 để không lộ sự tồn tại của tài nguyên.

## Chưa làm

- Đính kèm tệp (ngoài phạm vi MVP đã chọn).
