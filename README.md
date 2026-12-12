# Meet API

Một Cloudflare Worker quản lý Live cho nhiều website. Mỗi VPS khách chạy website Trường học riêng trên Ubuntu và sử dụng Cloudflare Realtime SFU qua Meet API.

[![Triển khai ngay trên Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lehuunghi/meet-api)

**Cài trực tiếp trên Cloudflare**

1. Bấm nút trên, chọn tài khoản Cloudflare và cấp quyền kết nối GitHub. Đặt tên repository mới nếu tài khoản GitHub đã có `meet-api`.
2. Nhập `MEET_SETUP_KEY` trong mục bí mật của màn hình cài. Tạo một mã ngẫu nhiên bằng `openssl rand -hex 32` và lưu lại. Bấm **Deploy** với lệnh mặc định `npm run deploy` để Cloudflare tạo Worker, D1, R2, lịch sao lưu và chạy migration.
3. Trong Worker vừa tạo, mở **Settings → Domains & Routes → Add → Custom Domain**. Chọn hoặc nhập tên miền đã có trong tài khoản, ví dụ `meet-api.va.edu.vn`. Cloudflare tạo bản ghi DNS và cấp HTTPS. Chọn tên miền chưa trỏ đến dịch vụ khác.
4. Mở `https://TÊN-MIỀN/admin`, nhập mã `MEET_SETUP_KEY` và đặt tài khoản quản trị đầu tiên. Các lần đăng nhập sau dùng tài khoản vừa tạo.

Luồng này chạy trên Cloudflare. Nút cài chuyển bạn tới màn hình triển khai Worker. Tên miền chính được gắn trong mục **Custom Domain** của Worker vừa tạo. Khi chuyển Worker hoặc khôi phục D1, giữ nguyên `MEET_SETUP_KEY` để đọc cấu hình mã hóa và giữ đăng nhập của quản trị viên. [Deploy to Cloudflare](https://developers.cloudflare.com/workers/platform/deploy-buttons/) · [Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

| Nơi chạy | Dữ liệu và dịch vụ |
| --- | --- |
| Cloudflare | Meet API, D1, ứng dụng SFU riêng cho từng tên miền, cấu hình ghi hình và R2 |
| VPS khách | Website Go, giao diện, Nginx, HTTPS, MySQL/MariaDB và Redis nội bộ |
| R2 | Bản ghi trong bucket riêng của từng website nếu bật ghi hình |

Tài khoản, lớp, môn, điểm danh và kết quả thuộc cơ sở dữ liệu website. Worker xác thực website, giới hạn SFU theo ứng dụng đã được cấp. Lõi Go tiếp tục kiểm tra quyền vào lớp của từng người.

## Triển khai Worker từ GitHub Actions

Sau khi chuẩn bị quyền Cloudflare một lần, vào **Actions → Triển khai Meet API lên Cloudflare → Run workflow**, chọn nhánh `main` và nhập tên miền chính. Workflow tự tạo hoặc dùng lại D1 và R2, áp dụng migration, gắn tên miền HTTPS và khởi tạo quản trị viên. Mở `https://TÊN-MIỀN/admin` để đăng nhập. Tên miền phải nằm trong một zone Cloudflare đang hoạt động của tài khoản đã cấu hình. Workflow giữ nguyên các tên miền đã có origin hoặc gắn với Worker khác. [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

| GitHub Actions | Tên | Giá trị |
| --- | --- | --- |
| Variables | `CLOUDFLARE_ACCOUNT_ID` | ID tài khoản Cloudflare |
| Secrets | `CLOUDFLARE_API_TOKEN` | Token có quyền Workers Scripts Write, D1 Write, Workers R2 Storage Write trên tài khoản, và Workers Routes Write, Zone Read, DNS Read trên zone đích |
| Secrets | `MEET_ADMIN_TOKEN`, `MEET_SITE_CONFIG_KEY`, `MEET_AUTH_PEPPER` | Ba giá trị riêng, mỗi giá trị sinh bằng `openssl rand -hex 32` |
| Secrets | `MEET_FIRST_ADMIN_PASSWORD` | Mật khẩu tạm của tài khoản quản trị đầu tiên, từ 12 đến 256 ký tự |
| Variables tùy chọn | `MEET_FIRST_ADMIN_USERNAME` | Mặc định `admin` |
| Variables tùy chọn | `MEET_WORKER_NAME`, `MEET_D1_NAME`, `MEET_BACKUP_BUCKET`, `MEET_BACKUP_SECONDARY_BUCKET` | Tên tài nguyên, mặc định lần lượt `meet-api`, `meet-api`, `meet-api-backups`, `meet-api-backups-secondary` |

Khi nâng cấp, giữ nguyên tên tài nguyên, khóa mã hóa cấu hình và khóa mật khẩu đã dùng. Giá trị mật khẩu tạm chỉ dùng để tạo quản trị viên khi D1 chưa có quản trị viên hoạt động. Khi đăng nhập lần đầu, quản trị viên đặt mật khẩu mới. [Quyền triển khai của Cloudflare](https://developers.cloudflare.com/workers/authorization/workers/) · [GitHub Actions cho Worker](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

## Cài Worker thủ công

1. Tạo D1, sao chép `wrangler.example.toml` thành `wrangler.toml`, điền ID D1 và tên miền Meet API trong `routes`. Dùng `--config wrangler.toml` cho các lệnh dưới đây.
2. Tạo bucket R2 riêng tư và gắn binding `BACKUPS`. Đặt `BACKUP_BUCKET_NAME` trùng với bucket này. Tạo ba giá trị độc lập bằng `openssl rand -hex 32` cho `ADMIN_TOKEN`, `SITE_CONFIG_KEY` và `AUTH_PEPPER`. Dùng `--secrets-file` với tệp bí mật lưu ngoài repository. Giữ bản khôi phục của hai khóa sau cho D1 và các bản sao theo website.
3. Chạy `npx wrangler d1 migrations apply DB --remote --config wrangler.toml`, rồi `npx wrangler deploy --config wrangler.toml --secrets-file ĐƯỜNG_DẪN_TỆP_JSON`. Kiểm tra `GET /healthz`.
4. Tạo quản trị viên ban đầu qua `POST /v1/admin/accounts` với Bearer `ADMIN_TOKEN` và JSON gồm `username`, `password` và `"role":"admin"`.

Trong **Website → Thêm website**, nhập tên miền, ngày đăng ký và ngày hết hạn. Khi lưu xong, mở **Chi tiết** để xem địa chỉ Meet API, mã website, API đăng ký, API đồng bộ và cấu hình dịch vụ. Bộ cài trên VPS tạo khóa kết nối riêng và xác minh tên miền khi đăng ký. Trên Worker, API quản trị `POST /v1/admin/sites/<domain>` tạo mới, còn `PUT` cập nhật hoặc tạo theo luồng cũ. Ví dụ cấu hình chạy Live qua API:

```json
{"appId":"SFU_APP_ID","appSecret":"SFU_APP_SECRET","enabled":true,"recording":{"mode":"none"}}
```

Giữ cấu hình có khóa trong tệp chỉ chủ đọc được. Có thể gửi tệp bằng `curl --json @site.json` cùng header xác thực tại máy quản trị. API chỉ gửi lại ID, tên miền và App ID. `GET` cùng đường dẫn cho biết website đã đăng ký kết nối hay chưa và phiên bản cấu hình.

Vào **Cài đặt → Cloudflare SFU → Thêm Cloudflare SFU**, điền App ID và App Secret rồi chọn website hoặc để trống để lưu trong danh sách. Một website có tối đa 12 SFU, mỗi ứng dụng cấp cho một website. Muốn chuyển ứng dụng sang website khác, gỡ khỏi website cũ và thay App Secret trên Cloudflare. Meet API kiểm tra kết nối mỗi 24 giờ, dừng phân lớp mới khi mất kết nối và tự dùng lại khi kiểm tra thành công. Chọn **Kiểm tra** để chạy ngay. [Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/api/)

Meet API Client v0.5.3 áp dụng giới hạn lớp đồng thời và báo cáo số liệu lên Meet API. Mốc 85% của hạn mức GB/tháng dùng số liệu WebRTC ước tính để dừng phân lớp mới. Lớp đã cấp SFU giữ kết nối hiện tại. Hóa đơn Cloudflare dùng số liệu của nhà cung cấp.

### Quản trị website và người dùng

Trong `/admin`, quản trị viên có thể thêm, chỉnh sửa hoặc tìm tên miền, xem trạng thái kết nối, gia hạn, đổi cấu hình SFU và ghi hình, hoặc thu hồi kết nối VPS. **Ngày hết hạn** có hiệu lực hết ngày theo giờ Việt Nam. Qua ngày đó Worker từ chối mở phiên hoặc thao tác SFU mới và báo Live đã hết hạn. Dữ liệu trên VPS và quyền tải bản sao được giữ. Để trống ngày hết hạn nếu dùng vô thời hạn. Với dữ liệu nâng cấp chưa từng ghi ngày đăng ký, nhập ngày thật trong màn hình chỉnh sửa.

Tài khoản **Quản trị viên** được tạo, khóa và đặt lại mật khẩu tài khoản khác. Tài khoản **Vận hành** quản lý tên miền và bản sao lưu. Mỗi tài khoản tự đổi mật khẩu. Đổi hoặc đặt lại mật khẩu sẽ thu hồi phiên cũ.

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

Trong **Cài đặt → Thêm máy ghi**, nhập địa chỉ HTTPS của Worker ghi hình và tạo hoặc dán `RECORDER_SECRET` gồm 64 ký tự hex. Đặt cùng mã trên Worker ghi hình, lưu rồi bấm **Phân phối website** để chọn nơi được cấp. Dùng **Hướng dẫn cài đặt** để xem luồng Windows và Ubuntu cho cụm máy ghi. Để dùng chung đúng hostname của Meet API, tạo Worker Routes riêng cho `/request` và `/capacity` đến Worker ghi hình. Mỗi máy ghi bổ sung cần origin HTTPS riêng. [Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) Dùng **Kiểm tra** để xem kết nối và số lớp đang ghi. Mục **Giới hạn** ghi mức lớp đồng thời qua API `/capacity` của Worker ghi hình. Meet API kiểm tra lại mỗi 24 giờ và dừng cấp lượt mới cho máy ghi mất kết nối.

Ở chế độ **Cloudflare**, có thể thêm tối đa 8 địa chỉ máy ghi. Mỗi buổi được gán một địa chỉ trong danh sách. Hãy kết thúc các tác vụ ghi đang chạy trước khi gỡ hoặc đổi token máy ghi.

## Phát hành một đường dẫn cài đặt

Đối với VPS aaPanel, dùng [Meet API Client](https://github.com/lehuunghi/meet-api-client). Sau khi VPS kết nối, cấp **Mã website** trong phần **Kết nối website** rồi mở `/setup` để tạo trường và tài khoản quản trị. Mã khởi tạo dùng một lần và hết hạn sau 24 giờ. Mở **Cài đặt → Cloudflare SFU** để cấp ứng dụng Live. Mở **Chi tiết** website để chọn chế độ ghi và kho video. Lịch và kho sao lưu nằm trong mục **Sao lưu**.

Phần dưới mô tả bộ cài Ubuntu độc lập trước đây.

Cần quyền đọc mã nguồn Meet Server và checkout có commit cố định trong [runtime/upstream-commit](runtime/upstream-commit). Máy dựng dùng Go theo `go.mod`, Node.js, npm và Python 3.

```bash
bash scripts/build-school.sh /path/to/meet-server
bash scripts/package-release.sh dist https://meet-api.example.org https://downloads.example.org/school /secure/release-private.pem
```

Lệnh đầu chạy kiểm thử Go, dựng giao diện và lõi Linux amd64. Lệnh thứ hai ký gói và tạo `install.sh` chứa khóa công khai để xác minh gói. Dùng một cặp khóa phát hành lâu dài và lưu khóa riêng trên hệ thống dựng. Phục vụ `install.sh`, `meet-school-linux-amd64.tar.gz` và tệp `.sig` tại cùng URL phát hành HTTPS.

### Cập nhật website

1. Dựng và ký gói từ commit phát hành, rồi tải ba tệp lên cùng thư mục HTTPS. Dùng mã đầy đủ từ `git rev-parse HEAD` ở repository `meet-api` để nhận diện bản dựng.
2. Vào **Website → Phiên bản website**, công bố commit và URL `install.sh`.
3. Bấm **Nâng cấp** ở dòng website cần cập nhật. VPS xác minh chữ ký và commit, sao lưu SQL rồi cập nhật khi hết buổi Live. Danh sách hiển thị yêu cầu đang chờ, lỗi hoặc commit VPS đã cài.
4. Với website đã cài bộ cài cũ, bật nhận cập nhật một lần bằng `sudo bash meet-install.sh --enable-updates` với bản cài mới phát hành cho cùng Meet API. Bộ cài giữ khóa xác minh đã ghim nếu có. Nếu cần phục hồi, bản sao SQL trước nâng cấp nằm tại `/var/lib/meet-site/pre-upgrade.sql`.

Trên **Ubuntu 24.04 x86_64** mới, người quản trị tải và chạy một đường dẫn. URL sau là ví dụ thay bằng URL phát hành đã cấu hình:

```bash
curl -fsSL https://downloads.example.org/school/install.sh -o meet-install.sh && sudo bash meet-install.sh
```

Nhập tên miền ở bước cuối. Cần trỏ DNS về VPS và cho phép HTTP/HTTPS để cấp chứng chỉ. Bộ cài ghi dịch vụ systemd, nhờ Meet API xác minh quyền kiểm soát tên miền và tự nhận cấu hình. Khi bộ cài in ra mã khởi tạo, mở `/setup` qua HTTPS và đặt tài khoản quản trị ban đầu. Mật khẩu cuối được đặt ngay trong bước khởi tạo có mã riêng cho VPS. Website khởi động ở chế độ Trường học.

## Sao lưu và chuyển Worker

Mở **Sao lưu → Đặt lịch** ở website cần cấu hình. Chọn giờ Việt Nam, lặp hằng ngày hoặc một ngày trong tuần, và loại bản sao cần tạo. Meet API kiểm tra lịch mỗi 5 phút. VPS nhận yêu cầu qua lần đồng bộ gần nhất rồi chạy theo dịch vụ sao lưu đã cài. Dùng **Xem bản sao** để sao lưu ngay, tải, phục hồi cấu hình hoặc xóa từng bản trong kho đang chọn. Nút Xóa chỉ áp dụng cho kho đang chọn.

Kho `BACKUPS` tách bản sao theo ID từng website. **Cấu hình Meet** chứa dữ liệu đủ khôi phục kết nối Worker. **Dữ liệu VPS** chứa bản dump MariaDB và cấu hình ứng dụng, được mã hóa bằng `age` trước khi tải lên. Chọn kho R2 video riêng trong chi tiết website. Lưu khóa giải mã tại `/etc/meet-site/backup-identity.age` ở nơi quản trị kiểm soát ngoài VPS. Kho R2 giữ bản sao cho đến khi chính sách lưu giữ của bạn xử lý.

Khi Worker có binding `BACKUPS_SECONDARY`, bản sao cấu hình và dữ liệu VPS mới được ghi vào cả hai kho. Chọn **Kho chính** hoặc **Kho thứ hai** trong **Sao lưu R2** để tải hoặc phục hồi. Bản sao cũ vẫn tải được từ kho chính. Kho thứ hai dùng bucket riêng trong cùng tài khoản Cloudflare. Nếu lần sao lưu VPS chưa hoàn tất ở cả hai kho, VPS giữ tệp đã mã hóa để thử lại. [Cloudflare R2](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

- **Từng website.** Dùng mục **Sao lưu** và **Khôi phục cấu hình** tại `/admin`, hoặc API `GET /v1/admin/sites/<domain>/backup` và `POST /v1/admin/sites/<domain>/restore` nếu đã đặt Bearer admin. Worker mới cần cùng `MEET_SETUP_KEY` hoặc cùng `SITE_CONFIG_KEY` theo phương thức cài ban đầu và D1 đã áp dụng migration. Restore yêu cầu tên miền và các tài nguyên chưa có trong D1 đích. ID và thông tin kết nối của VPS được giữ qua lần chuyển.
- **Toàn bộ trung tâm.** Xuất bằng `npx wrangler d1 export meet-api --remote --output meet-api.sql.backup`. Giữ cùng phiên bản mã và thông tin D1, R2, SFU, Worker Secrets. Khi tạo database đích hoàn toàn trống, nạp bằng `npx wrangler d1 execute meet-api --remote --file meet-api.sql.backup`. Xuất toàn DB chứa cả bảng migration, nên nhập vào D1 trống trước khi chạy migration mới.
- **Cùng tài khoản Cloudflare.** Có thể dùng lại D1, R2 và SFU. Thử Worker mới trước khi chuyển tên miền API.
- **Khác tài khoản Cloudflare.** Sao chép object R2 nếu thay bucket, chuẩn bị ứng dụng SFU và khóa mới. Sau khi kết thúc các buổi Live và ghi hình, đặt `enabled: false`, cập nhật với `replaceApp: true` và giữ `enabled: false` cho lần thay App ID. Sau khi VPS nhận cấu hình, bật lại Live. Giữ cùng tên miền Meet API để VPS tự tiếp tục đồng bộ.
- **Di chuyển VPS.** Hướng DNS về máy mới, thu hồi kết nối cũ rồi chạy bộ cài trên VPS mới. Dùng bản `.tar.gz.age` đã tải xuống và khóa giải mã với công cụ phục hồi của Meet API Client. [Hướng dẫn phục hồi VPS](https://github.com/lehuunghi/meet-api-client#phục-hồi-và-đổi-tên-miền).
- **Đổi tên miền.** Sao lưu và thu hồi kết nối VPS trước, sau đó vào **Chi tiết → Kết nối website → Đổi tên miền**. Website giữ ID, bản sao và cấu hình. Máy ghi cấp từ Cài đặt tự nhận khóa theo tên miền mới. Trỏ DNS, cài website theo tên miền mới và phục hồi dữ liệu VPS.

## Máy ghi riêng

Vào **Cài đặt → Máy ghi** để thêm địa chỉ HTTPS và khóa `RECORDER_SECRET` của từng máy ghi hỗ trợ giao thức Meet Cloud Recorder. Vào **Website → Chi tiết → Máy ghi và R2 video**, chọn **Máy ghi đã cấp (Cloudflare)**, đánh dấu các máy cần dùng và điền kho video. VPS nhận khóa riêng theo từng website. Tạm dừng Live trước khi gỡ máy đang được sử dụng.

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
