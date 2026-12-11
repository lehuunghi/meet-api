# Meet API

Một Cloudflare Worker quản lý Live cho nhiều website. Mỗi VPS khách chạy website Trường học riêng trên Ubuntu và sử dụng Cloudflare Realtime SFU qua Meet API.

| Nơi chạy | Dữ liệu và dịch vụ |
| --- | --- |
| Cloudflare | Meet API, D1, ứng dụng SFU riêng cho từng tên miền, cấu hình ghi hình và R2 |
| VPS khách | Website Go, giao diện, Nginx, HTTPS, MySQL/MariaDB và Redis nội bộ |
| R2 | Bản ghi trong bucket riêng của từng website nếu bật ghi hình |

Tài khoản, lớp, môn, điểm danh và kết quả thuộc cơ sở dữ liệu website. Worker xác thực website, giới hạn SFU theo ứng dụng đã được cấp. Lõi Go tiếp tục kiểm tra quyền vào lớp của từng người.

## Cài Worker

1. Tạo D1, sao chép `wrangler.example.toml` thành `wrangler.toml`, điền ID D1 và tên miền Meet API trong `routes`.
2. Tạo hai giá trị độc lập bằng `openssl rand -hex 32`. Đặt chúng vào `ADMIN_TOKEN` và `SITE_CONFIG_KEY` bằng `npx wrangler secret put TÊN_KHÓA`. Giữ bản khôi phục của `SITE_CONFIG_KEY` trong kho khóa vì khóa này cần cho cả bản xuất D1 lẫn bản sao lưu theo website.
3. Chạy `npx wrangler d1 migrations apply meet-api --remote`, rồi `npx wrangler deploy`. Kiểm tra `GET /healthz`.

Tạo một ứng dụng [Realtime SFU](https://developers.cloudflare.com/realtime/sfu/api/) cho từng website. Trên Worker, gọi `PUT /v1/admin/sites/<domain>` bằng Bearer `ADMIN_TOKEN` để chuẩn bị tên miền trước khi chạy bộ cài. Ví dụ cấu hình chạy Live:

```json
{"appId":"SFU_APP_ID","appSecret":"SFU_APP_SECRET","enabled":true,"recording":{"mode":"none"}}
```

Giữ cấu hình có khóa trong tệp chỉ chủ đọc được. Có thể gửi tệp bằng `curl --json @site.json` cùng header xác thực tại máy quản trị. API chỉ gửi lại ID, tên miền và App ID. `GET` cùng đường dẫn cho biết website đã đăng ký kết nối hay chưa và phiên bản cấu hình.

### Ghi hình riêng cho website

`recording.mode` hỗ trợ `none`, `browser`, `cluster` và `cloudflare`. Các chế độ có ghi yêu cầu bucket R2 riêng với khóa có phạm vi của bucket đó. Cấu hình ví dụ:

```json
{
  "mode": "cloudflare",
  "retentionDays": 30,
  "storage": {
    "account": "0123456789abcdef0123456789abcdef",
    "bucket": "recordings-school-a",
    "access": "R2_ACCESS_KEY",
    "secret": "R2_SECRET_KEY"
  },
  "recorder": {"origin":"https://recorder.example.org","token":"SITE_SPECIFIC_RECORDER_TOKEN"}
}
```

Đăng ký website với dịch vụ máy ghi tương ứng. Với [Worker ghi hình của Meet Server](https://github.com/lehuunghi/meet-server/blob/main/runtime/cloud-recorder/wrangler.jsonc), tạo token 64 ký tự hex theo giao thức của máy ghi với site ID do Meet API cấp và origin HTTPS của website. Có thể tạo site với `mode: none` để lấy ID trước, rồi cập nhật máy ghi. Chế độ `cluster` dùng cụm máy ghi đăng ký ở lõi website theo quy trình upstream. Bộ cài Ubuntu cung cấp website và kết nối, còn máy ghi là dịch vụ tùy chọn triển khai riêng. Khóa SFU được giữ trên Worker, còn khóa R2 riêng của website được cấp cho chính máy chủ website để phục vụ bản ghi.

## Phát hành một đường dẫn cài đặt

Cần quyền đọc mã nguồn Meet Server và checkout có commit cố định trong [runtime/upstream-commit](runtime/upstream-commit). Máy dựng dùng Go theo `go.mod`, Node.js, npm và Python 3.

```bash
bash scripts/build-school.sh /path/to/meet-server
bash scripts/package-release.sh dist https://meet-api.example.org https://downloads.example.org/school /secure/release-private.pem
```

Lệnh đầu chạy kiểm thử Go, dựng giao diện và lõi Linux amd64. Lệnh thứ hai ký gói và tạo `install.sh` chứa khóa công khai để xác minh gói. Dùng một cặp khóa phát hành lâu dài và lưu khóa riêng trên hệ thống dựng. Phục vụ `install.sh`, `meet-school-linux-amd64.tar.gz` và tệp `.sig` tại cùng URL phát hành HTTPS.

Trên **Ubuntu 24.04 x86_64** mới, người quản trị tải và chạy một đường dẫn. URL sau là ví dụ thay bằng URL phát hành đã cấu hình:

```bash
curl -fsSL https://downloads.example.org/school/install.sh -o meet-install.sh && sudo bash meet-install.sh
```

Nhập tên miền ở bước cuối. Cần trỏ DNS về VPS và cho phép HTTP/HTTPS để cấp chứng chỉ. Bộ cài ghi dịch vụ systemd, nhờ Meet API xác minh quyền kiểm soát tên miền và tự nhận cấu hình. Khi bộ cài in ra mã khởi tạo, mở `/setup` qua HTTPS và đặt tài khoản quản trị ban đầu. Mật khẩu cuối được đặt ngay trong bước khởi tạo có mã riêng cho VPS. Website khởi động ở chế độ Trường học.

## Sao lưu và chuyển Worker

- **Từng website.** Dùng `GET /v1/admin/sites/<domain>/backup` với Bearer admin để lấy cấu hình đã mã hóa. Gửi nguyên tệp đó vào `POST /v1/admin/sites/<domain>/restore` trên Worker mới có cùng `SITE_CONFIG_KEY` và một database đã áp dụng migration. Restore yêu cầu tên miền và các tài nguyên chưa có trong D1 đích. ID và thông tin kết nối của VPS được giữ qua lần chuyển.
- **Toàn bộ trung tâm.** Xuất bằng `npx wrangler d1 export meet-api --remote --output meet-api.sql.backup`. Giữ cùng phiên bản mã và thông tin D1, R2, SFU, Worker Secrets. Khi tạo database đích hoàn toàn trống, nạp bằng `npx wrangler d1 execute meet-api --remote --file meet-api.sql.backup`. Xuất toàn DB chứa cả bảng migration, nên nhập vào D1 trống trước khi chạy migration mới.
- **Cùng tài khoản Cloudflare.** Có thể dùng lại D1, R2 và SFU. Thử Worker mới trước khi chuyển tên miền API.
- **Khác tài khoản Cloudflare.** Sao chép object R2 nếu thay bucket, chuẩn bị ứng dụng SFU và khóa mới. Sau khi kết thúc các buổi Live và ghi hình, đặt `enabled: false`, cập nhật với `replaceApp: true` và giữ `enabled: false` cho lần thay App ID. Sau khi VPS nhận cấu hình, bật lại Live. Giữ cùng tên miền Meet API để VPS tự tiếp tục đồng bộ.
- **Di chuyển VPS.** Sao lưu SQL, cấu hình ứng dụng và thông tin kết nối của chính VPS. Nếu cấp VPS mới thay cho VPS đã mất, thu hồi kết nối cũ bằng `POST /v1/admin/sites/<domain>/reset` rồi chạy bộ cài trên VPS mới. Quy trình nhập lại dữ liệu website cần thực hiện riêng với bản sao lưu VPS.

## Mở rộng website

Bộ cài này khởi tạo lõi Trường học. Tùy chỉnh nhận diện bằng chức năng của lõi hiện có. Upstream có sẵn chế độ Khóa học/VIP riêng. Mô-đun bật Khóa học song song với Trường học cần một bản phát hành bổ sung và kiểm thử chuyển đổi dữ liệu.

## Kiểm tra

```bash
npm test
bash -n install/ubuntu.sh
bash -n scripts/build-school.sh
bash -n scripts/package-release.sh
```

Bài kiểm tra Worker mô phỏng D1 và SFU để kiểm tra xác minh tên miền, cách ly website, thu hồi truy cập, giới hạn R2 theo website và khôi phục cấu hình.
