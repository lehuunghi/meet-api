import { dashboardScript } from "./dashboard-client.mjs";
import { dashboardStyles } from "./dashboard-style.mjs";

const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Quản trị Meet API</title>
<link rel="stylesheet" href="/admin/style.css">
<script type="module" src="/admin/app.js"></script>
</head>
<body>
<header class="topbar">
  <div class="top-inner">
    <a class="brand" href="/admin">Meet API</a>
    <nav id="nav" hidden aria-label="Quản trị">
      <button id="websites-tab" class="tab" type="button" aria-current="page"><span class="nav-icon" data-icon="website" aria-hidden="true"></span>Website</button>
      <button id="backups-tab" class="tab" type="button"><span class="nav-icon" data-icon="backup" aria-hidden="true"></span>Sao lưu</button>
      <button id="settings-tab" class="tab" type="button"><span class="nav-icon" data-icon="settings" aria-hidden="true"></span>Cài đặt</button>
      <button id="accounts-tab" class="tab" type="button" hidden><span class="nav-icon" data-icon="account" aria-hidden="true"></span>Tài khoản</button>
    </nav>
  </div>
  <details class="header-actions" id="header-actions" hidden>
    <summary aria-label="Menu tài khoản"><span class="nav-icon" data-icon="account" aria-hidden="true"></span></summary>
    <div class="account-menu">
      <button type="button" id="password-button" class="quiet">Đổi mật khẩu</button>
      <button type="button" id="logout" class="quiet">Đăng xuất</button>
    </div>
  </details>
</header>
<main>
  <section id="session-check" class="login" aria-labelledby="session-check-title">
    <h1 id="session-check-title">Kết nối quản trị</h1>
    <p id="session-feedback" class="feedback" role="status">Đang kiểm tra phiên đăng nhập…</p>
    <button type="button" id="retry-session" class="primary" hidden>Thử lại</button>
  </section>
  <section id="first-setup" class="login" hidden aria-labelledby="first-setup-title">
    <h1 id="first-setup-title">Tạo quản trị viên đầu tiên</h1>
    <form id="setup-form">
      <label>Mã MEET_SETUP_KEY<input name="key" type="password" autocomplete="off" required minlength="64" maxlength="64"></label>
      <label>Tên đăng nhập<input name="username" value="admin" autocomplete="username" minlength="3" maxlength="64" required></label>
      <label>Mật khẩu quản trị<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
      <p class="feedback" id="setup-feedback" role="status"></p>
      <button class="primary">Tạo tài khoản</button>
    </form>
  </section>
  <section id="sign-in" class="login" hidden aria-labelledby="sign-in-title">
    <h1 id="sign-in-title">Đăng nhập quản trị</h1>
    <form id="login-form">
      <label>Tên đăng nhập<input name="username" autocomplete="username" required></label>
      <label>Mật khẩu<input type="password" name="password" autocomplete="current-password" required></label>
      <p class="feedback" id="login-feedback" role="status"></p>
      <button class="primary">Đăng nhập</button>
    </form>
  </section>
  <div id="tab-connection" class="actions" hidden>
    <p id="tab-connection-feedback" class="feedback" role="status"></p>
    <button type="button" id="retry-tab">Tải lại dữ liệu</button>
  </div>
  <section id="websites" hidden>
    <div class="section-head">
      <h1>Website</h1>
    </div>
    <div class="site-toolbar">
      <form id="search-form" class="site-search" role="search">
        <label class="visually-hidden" for="site-search-input">Tìm tên miền</label>
        <input id="site-search-input" name="q" type="search" placeholder="Tìm tên miền">
        <button type="submit" aria-label="Tìm website" class="site-search-button"><span class="search-icon" aria-hidden="true"></span></button>
      </form>
      <div class="actions"><button type="button" id="publish-release" class="quiet secondary" hidden>Phiên bản website</button><button type="button" class="primary" id="new-site"><span aria-hidden="true">+</span> Thêm website</button></div>
    </div>
    <div class="site-table">
      <div class="table-wrap">
        <table>
          <thead><tr><th scope="col">Tên miền</th><th scope="col">Trạng thái</th><th scope="col">Phiên bản</th><th scope="col">Sao lưu VPS gần nhất</th><th scope="col"><span class="visually-hidden">Thao tác</span></th></tr></thead>
          <tbody id="site-list"></tbody>
        </table>
      </div>
      <p class="empty" id="sites-empty" hidden>Chưa có website phù hợp.</p>
      <div class="panel-end"><button type="button" id="more-sites" hidden>Tải thêm</button></div>
    </div>
  </section>
  <section id="backups" hidden>
    <div class="section-head">
      <div><h1>Sao lưu</h1><p>Đặt lịch và quản lý bản sao của từng website.</p></div>
      <button type="button" id="restore-button" hidden>Khôi phục cấu hình</button>
    </div>
    <p class="hint" id="backup-stores"></p>
    <div class="panel">
      <form id="backup-search" class="toolbar">
        <label class="search-label">Tìm tên miền<input name="q" type="search"></label>
        <button type="submit">Tìm</button>
      </form>
      <div class="table-wrap"><table>
        <thead><tr><th scope="col">Tên miền</th><th scope="col">Lịch sao lưu (UTC+7)</th><th scope="col">Sao lưu VPS gần nhất</th><th scope="col">Thao tác</th></tr></thead>
        <tbody id="backup-site-list"></tbody>
      </table></div>
      <div class="panel-end"><button type="button" id="more-backups" hidden>Tải thêm</button></div>
    </div>
  </section>
  <section id="accounts" hidden>
    <div class="section-head">
      <div><h1>Tài khoản</h1><p>Phân quyền cho người quản trị Meet API.</p></div>
      <button type="button" class="primary" id="new-account">Thêm tài khoản</button>
    </div>
    <div class="panel table-wrap"><table>
      <thead><tr><th scope="col">Tên đăng nhập</th><th scope="col">Vai trò</th><th scope="col">Trạng thái</th><th scope="col">Đăng nhập gần nhất</th><th scope="col">Thao tác</th></tr></thead>
      <tbody id="account-list"></tbody>
    </table></div>
  </section>
  <section id="settings" hidden>
    <div class="section-head">
      <div><h1>Cài đặt</h1><p>Quản lý cấu hình Live và máy ghi theo website.</p></div>
    </div>
    <section id="sfu-settings" hidden>
      <div class="section-head">
        <div><h2>Cloudflare SFU</h2><p>Khai báo ứng dụng, kiểm tra kết nối và cấp theo website.</p></div>
        <button type="button" class="primary" id="new-sfu">Thêm Cloudflare SFU</button>
      </div>
      <div class="panel">
        <form id="sfu-search" class="toolbar">
          <label class="search-label">Tìm SFU hoặc website<input name="q" type="search"></label>
          <button type="submit">Tìm</button>
        </form>
        <div class="table-wrap"><table>
          <thead><tr><th scope="col">Ứng dụng</th><th scope="col">Website</th><th scope="col">Kết nối</th><th scope="col">Lớp</th><th scope="col">GB/tháng</th><th scope="col">Thao tác</th></tr></thead>
          <tbody id="sfu-list"></tbody>
        </table></div>
        <div class="panel-end"><button type="button" id="more-sfus" hidden>Tải thêm</button></div>
      </div>
    </section>
    <section id="native-recorder-settings" hidden>
      <div class="section-head">
        <div><h2>Máy ghi cục bộ</h2><p>Ghép máy Windows hoặc Ubuntu với website.</p></div>
        <div class="actions"><button type="button" id="recorder-guide">Hướng dẫn cài đặt</button><button type="button" class="primary" id="new-recorder">Thêm máy ghi cục bộ</button></div>
      </div>
      <div class="panel">
        <form id="recorder-search" class="toolbar">
          <label class="search-label">Tìm máy ghi hoặc website<input name="q" type="search"></label>
          <button type="submit">Tìm</button>
        </form>
        <div class="table-wrap"><table>
          <thead><tr><th scope="col">Máy ghi</th><th scope="col">Website</th><th scope="col">Kết nối</th><th scope="col">Lớp ghi</th><th scope="col">Thao tác</th></tr></thead>
          <tbody id="recorder-list"></tbody>
        </table></div>
        <div class="panel-end"><button type="button" id="more-recorders" hidden>Tải thêm</button></div>
      </div>
    </section>
  </section>
  <p class="feedback main-feedback" id="main-feedback" role="status"></p>
</main>
<dialog id="editor" aria-labelledby="dialog-title">
  <div class="dialog-inner">
    <div class="dialog-head"><h2 id="dialog-title"></h2><button type="button" id="close-editor" class="quiet">Đóng</button></div>
    <form id="dialog-form"></form>
    <p class="feedback" id="dialog-feedback" role="status"></p>
  </div>
</dialog>
</body>
</html>`;

export function serveDashboard(path) {
  if (path === "/") return new Response(null, { status: 302, headers: { Location: "/admin" } });
  const asset = path === "/admin" ? [html, "text/html;charset=UTF-8"] :
    path === "/admin/app.js" ? [dashboardScript, "text/javascript;charset=UTF-8"] :
    path === "/admin/style.css" ? [dashboardStyles, "text/css;charset=UTF-8"] : null;
  if (!asset) return null;
  return new Response(asset[0], { headers: {
    "Content-Type": asset[1], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  } });
}
