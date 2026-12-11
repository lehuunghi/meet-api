// Keep the browser script as source text so Wrangler cannot inject Worker helpers into it.
export const dashboardScript = String.raw`(function startDashboard() {
  const byId = id => document.getElementById(id);
  const editor = byId("editor");
  const form = byId("dialog-form");
  const state = { user: null, next: null, search: "", today: "", tab: "websites" };
  const date = value => value ? value.split("-").reverse().join("/") : "—";
  const timestamp = value => value ? new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "short", timeStyle: "short", timeZone: "Asia/Bangkok",
  }).format(new Date(value * 1000)) : "—";
  const sitePath = domain => "/v1/admin/sites/" + encodeURIComponent(domain);
  const element = (tag, label, className) => {
    const node = document.createElement(tag);
    if (label !== undefined) node.textContent = label;
    if (className) node.className = className;
    return node;
  };

  async function api(path, method = "GET", body) {
    const response = await fetch(path, {
      method, credentials: "same-origin",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Yêu cầu chưa hoàn tất.");
    return data;
  }

  function say(id, message = "", ok = false) {
    const node = byId(id);
    node.textContent = message;
    node.dataset.ok = String(ok);
  }

  function action(label, done, className) {
    const button = element("button", label, className);
    button.type = "button";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await done();
      } catch (error) {
        say(editor.open ? "dialog-feedback" : "main-feedback", error.message);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function field(label, name, attrs = {}) {
    const wrapper = element("label");
    const input = element("input");
    input.name = name;
    Object.assign(input, attrs);
    if (attrs.type === "checkbox") {
      wrapper.className = "check";
      wrapper.append(input, document.createTextNode(label));
    } else wrapper.append(document.createTextNode(label), input);
    return wrapper;
  }

  function choice(label, name, choices, value) {
    const wrapper = element("label");
    const input = element("select");
    input.name = name;
    for (const [key, text] of choices) {
      const option = element("option", text);
      option.value = key;
      input.add(option);
    }
    input.value = value;
    wrapper.append(document.createTextNode(label), input);
    return wrapper;
  }

  function grid(...children) {
    const group = element("div", undefined, "field-grid");
    group.append(...children);
    return group;
  }

  function controls(...children) {
    const group = element("div", undefined, "actions");
    group.append(...children);
    return group;
  }

  function cell(label, value) {
    const td = element("td");
    td.dataset.label = label;
    td.append(typeof value === "string" ? document.createTextNode(value) : value);
    return td;
  }

  function closeEditor() { editor.close(); }

  function openEditor(title, nodes, save) {
    byId("dialog-title").textContent = title;
    say("dialog-feedback");
    form.replaceChildren(...nodes);
    form.onsubmit = null;
    if (save) {
      const button = element("button", save.label, "primary");
      form.append(controls(button));
      form.onsubmit = async event => {
        event.preventDefault();
        say("dialog-feedback");
        button.disabled = true;
        try {
          await save.run(new FormData(form));
        } catch (error) {
          say("dialog-feedback", error.message);
        } finally {
          button.disabled = false;
        }
      };
    }
    if (!editor.open) editor.showModal();
  }

  async function showSites(append = false) {
    const query = new URLSearchParams();
    if (state.search) query.set("q", state.search);
    if (append && state.next) query.set("after", state.next);
    const result = await api("/v1/admin/sites?" + query);
    state.today = result.today;
    state.next = result.next;
    const list = byId("site-list");
    if (!append) list.replaceChildren();
    for (const site of result.sites) {
      const status = site.expired ? ["Hết hạn", "off"] :
        !site.enabled ? ["Tạm dừng", "off"] :
        !site.connected ? ["Chờ kết nối", "warn"] : ["Đang hoạt động", "ok"];
      const row = element("tr");
      row.append(cell("Tên miền", site.domain), cell("Đăng ký", date(site.registered_on)),
        cell("Hết hạn", site.expires_on ? date(site.expires_on) : "Không giới hạn"),
        cell("Trạng thái", element("span", status[0], "status " + status[1])),
        cell("Sao lưu VPS", timestamp(site.vps_backup_at)),
        cell("Thao tác", controls(action("Chỉnh sửa", () => editSite(site.domain)), action("Sao lưu", () => backups(site.domain)))));
      list.append(row);
    }
    byId("sites-empty").hidden = Boolean(list.children.length);
    byId("more-sites").hidden = !state.next;
  }

  async function editSite(domain) {
    const site = domain ? await api(sitePath(domain)) : {};
    const recording = site.recording || { mode: "none", retentionDays: 30 };
    const advanced = element("details");
    let recordingChanged = false;
    advanced.addEventListener("input", () => { recordingChanged = true; });
    const modes = [["none", "Không ghi"], ["browser", "Trình duyệt"], ["cluster", "Máy ghi riêng"], ["cloudflare", "Cloudflare"]];
    advanced.append(element("summary", "Máy ghi và R2 video"),
      grid(choice("Chế độ ghi", "mode", modes, recording.mode),
        field("Ngày giữ video", "retentionDays", { type: "number", min: "1", max: "3650", value: String(recording.retentionDays) }),
        field("R2 Account ID", "r2Account", { value: recording.storage?.account || "" }),
        field("R2 Bucket", "r2Bucket", { value: recording.storage?.bucket || "" }),
        field("R2 Access Key", "r2Access", { type: "password", autocomplete: "off" }),
        field("R2 Secret Key", "r2Secret", { type: "password", autocomplete: "off" }),
        field("Địa chỉ máy ghi Cloudflare", "recorderOrigin", { type: "url", value: recording.recorder?.origin || "" }),
        field("Token máy ghi", "recorderToken", { type: "password", autocomplete: "off" })),
      element("p", "Khóa đã lưu được giữ khi bạn để ô khóa trống.", "hint"));

    const nodes = [field("Tên miền", "domain", { required: true, value: domain || "", readOnly: Boolean(domain) }),
      grid(field("Ngày đăng ký", "registeredOn", { type: "date", required: true, value: site.registeredOn || state.today }),
        field("Ngày hết hạn", "expiresOn", { type: "date", value: site.expiresOn || "" })),
      grid(field("SFU App ID", "appId", { required: true, value: site.appId || "", readOnly: Boolean(site.enabled) }),
        field("SFU App Secret", "appSecret", { type: "password", required: !domain, autocomplete: "off" })),
      field("Cho phép sử dụng Live", "enabled", { type: "checkbox", checked: site.enabled ?? true }), advanced];

    if (domain && !site.enabled) nodes.push(field("Xác nhận thay ứng dụng SFU khi website đang tạm dừng",
      "replaceApp", { type: "checkbox" }));
    if (site.connected) {
      nodes.push(controls(action("Thu hồi kết nối VPS", async () => {
        if (!window.confirm("Thu hồi kết nối của " + domain + "? VPS sẽ cần xác minh lại tên miền.")) return;
        await api(sitePath(domain) + "/reset", "POST");
        closeEditor();
        await showSites();
      })));
    }
    openEditor(domain ? "Chỉnh sửa " + domain : "Thêm website", nodes, { label: "Lưu website", async run(data) {
      const selected = String(data.get("domain")).trim().toLowerCase();
      const payload = {
        appId: data.get("appId"), appSecret: data.get("appSecret"), enabled: data.has("enabled"),
        registeredOn: data.get("registeredOn"), expiresOn: data.get("expiresOn") || null, replaceApp: data.has("replaceApp"),
      };
      if (recordingChanged) {
        payload.recording = { mode: data.get("mode"), retentionDays: Number(data.get("retentionDays")) || 30 };
        if (data.get("r2Bucket")) payload.recording.storage = { account: data.get("r2Account"), bucket: data.get("r2Bucket"),
          access: data.get("r2Access"), secret: data.get("r2Secret") };
        if (data.get("recorderOrigin")) payload.recording.recorder = { origin: data.get("recorderOrigin"), token: data.get("recorderToken") };
      }
      await api(sitePath(selected), "PUT", payload);
      closeEditor();
      await showSites();
      say("main-feedback", "Đã lưu " + selected + ".", true);
    } });
  }

  async function backups(domain) {
    const path = sitePath(domain) + "/backups";
    const items = element("ul", undefined, "dialog-list");
    let cursor = null;
    const more = action("Tải thêm", () => refresh(true));
    async function refresh(append = false) {
      const response = await api(path + (append && cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
      cursor = response.cursor;
      if (!append) items.replaceChildren();
      const size = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
      for (const backup of response.items.sort((a, b) => b.uploaded.localeCompare(a.uploaded))) {
        const li = element("li");
        const text = element("span", (backup.kind === "config" ? "Cấu hình Meet" : "Dữ liệu VPS") +
          " · " + timestamp(Date.parse(backup.uploaded) / 1000) + " · " + size.format(backup.size / 1024) + " KB");
        const link = element("a", "Tải xuống", "button");
        link.href = path + "/" + backup.kind + "/" + encodeURIComponent(backup.name);
        li.append(text, link);
        items.append(li);
      }
      if (!items.children.length) items.append(element("li", "Chưa có bản sao trong R2.", "muted"));
      more.hidden = !cursor;
    }
    openEditor("Sao lưu " + domain, [controls(action("Sao lưu cấu hình", async () => {
      await api(path, "POST", { kind: "config" });
      await refresh();
      say("dialog-feedback", "Đã lưu bản cấu hình vào R2.", true);
    }, "primary"), action("Yêu cầu sao lưu VPS", async () => {
      await api(path, "POST", { kind: "vps" });
      say("dialog-feedback", "Đã gửi yêu cầu. VPS sẽ xử lý ở lần đồng bộ sao lưu tiếp theo.", true);
    })), items, controls(more)]);
    await refresh();
  }

  function restore() {
    openEditor("Khôi phục cấu hình website", [
      field("Tệp cấu hình Meet", "file", { type: "file", accept: ".json,application/json", required: true }),
      element("p", "Dùng bản sao cấu hình đã tải xuống cho tên miền chưa có trên Worker này.", "hint"),
    ], { label: "Khôi phục", async run(data) {
      const file = data.get("file");
      if (file.size > 32768) throw new Error("Tệp cấu hình vượt quá 32 KB.");
      const backup = JSON.parse(await file.text());
      if (typeof backup.domain !== "string") throw new Error("Tệp thiếu tên miền website.");
      await api(sitePath(backup.domain) + "/restore", "POST", backup);
      closeEditor();
      await showSites();
      say("main-feedback", "Đã khôi phục " + backup.domain + ".", true);
    } });
  }

  async function showAccounts() {
    const { accounts } = await api("/v1/admin/accounts");
    const list = byId("account-list");
    list.replaceChildren();
    for (const user of accounts) {
      const row = element("tr");
      const operations = controls();
      if (user.username !== state.user.username) {
        operations.append(action("Đặt lại mật khẩu", () => accountEditor(user)),
          action(user.enabled ? "Tạm khóa" : "Mở khóa", async () => {
            await api("/v1/admin/accounts/" + user.username, "PATCH", { enabled: !user.enabled });
            await showAccounts();
          }));
      }
      row.append(cell("Tên đăng nhập", user.username), cell("Vai trò", user.role === "admin" ? "Quản trị viên" : "Vận hành"),
        cell("Trạng thái", element("span", user.enabled ? (user.mustChange ? "Chờ đổi mật khẩu" : "Đang hoạt động") : "Đã khóa",
          "status " + (user.enabled ? "ok" : "off"))),
        cell("Đăng nhập", timestamp(user.lastLoginAt)), cell("Thao tác", operations));
      list.append(row);
    }
  }

  function accountEditor(user) {
    const nodes = user ? [] : [field("Tên đăng nhập", "username", { required: true, pattern: "[a-z0-9][a-z0-9_.\\-]{2,63}", autocomplete: "off" }),
      choice("Vai trò", "role", [["operator", "Vận hành"], ["admin", "Quản trị viên"]], "operator")];
    nodes.push(field("Mật khẩu tạm thời", "password", { type: "password", required: true, minLength: 12, autocomplete: "new-password" }));
    openEditor(user ? "Đặt lại mật khẩu " + user.username : "Thêm tài khoản", nodes, { label: "Lưu tài khoản", async run(data) {
      const payload = Object.fromEntries(data);
      if (user) await api("/v1/admin/accounts/" + user.username, "PATCH", payload);
      else await api("/v1/admin/accounts", "POST", payload);
      closeEditor();
      await showAccounts();
      say("main-feedback", "Người dùng sẽ đặt mật khẩu mới sau khi đăng nhập.", true);
    } });
  }

  function password() {
    const nodes = [];
    if (state.user.mustChange) nodes.push(element("p", "Hãy đặt mật khẩu mới để vào khu vực quản trị.", "hint"));
    nodes.push(field("Mật khẩu hiện tại", "current", { type: "password", required: true, autocomplete: "current-password" }),
      field("Mật khẩu mới", "password", { type: "password", required: true, minLength: 12, autocomplete: "new-password" }));
    openEditor("Đổi mật khẩu", nodes, { label: "Đổi mật khẩu", async run(data) {
      await api("/v1/admin/session/password", "POST", Object.fromEntries(data));
      closeEditor();
      await signedIn(await api("/v1/admin/session/me"));
      say("main-feedback", "Đã đổi mật khẩu.", true);
    } });
  }

  async function showTab(tab) {
    state.tab = tab;
    for (const section of ["websites", "accounts"]) {
      byId(section).hidden = section !== tab;
      byId(section + "-tab").setAttribute("aria-current", section === tab ? "page" : "false");
    }
    say("main-feedback");
    if (tab === "accounts") await showAccounts();
    else await showSites();
  }

  async function signedIn(user) {
    state.user = user;
    byId("first-setup").hidden = true;
    byId("sign-in").hidden = true;
    byId("header-actions").hidden = false;
    byId("nav").hidden = user.mustChange;
    byId("accounts-tab").hidden = user.role !== "admin";
    if (user.mustChange) password();
    else await showTab(state.tab);
  }

  function bind(id, callback) {
    byId(id).addEventListener("click", async () => {
      try { await callback(); }
      catch (error) { say(editor.open ? "dialog-feedback" : "main-feedback", error.message); }
    });
  }
  bind("close-editor", closeEditor);
  bind("password-button", password);
  bind("logout", async () => { await api("/v1/admin/session/logout", "POST"); location.reload(); });
  bind("new-site", () => editSite());
  bind("new-account", () => accountEditor());
  bind("websites-tab", () => showTab("websites"));
  bind("accounts-tab", () => showTab("accounts"));
  bind("more-sites", () => showSites(true));
  bind("restore-button", restore);
  byId("search-form").addEventListener("submit", async event => {
    event.preventDefault();
    state.search = new FormData(event.currentTarget).get("q");
    try { await showSites(); }
    catch (error) { say("main-feedback", error.message); }
  });
  byId("login-form").addEventListener("submit", async event => {
    event.preventDefault();
    const login = event.currentTarget;
    const button = login.querySelector("button");
    button.disabled = true;
    say("login-feedback");
    try {
      await signedIn(await api("/v1/admin/session/login", "POST", Object.fromEntries(new FormData(login))));
      login.reset();
    } catch (error) {
      say(byId("sign-in").hidden ? "main-feedback" : "login-feedback", error.message);
    } finally { button.disabled = false; }
  });
  byId("setup-form").addEventListener("submit", async event => {
    event.preventDefault();
    const setup = event.currentTarget;
    const button = setup.querySelector("button");
    button.disabled = true;
    say("setup-feedback");
    try {
      const { username } = await api("/v1/admin/setup", "POST", Object.fromEntries(new FormData(setup)));
      setup.reset();
      byId("first-setup").hidden = true;
      byId("sign-in").hidden = false;
      const form = byId("login-form");
      form.elements.username.value = username;
      form.elements.password.focus();
      say("login-feedback", "Đã tạo tài khoản quản trị. Hãy đăng nhập.", true);
    } catch (error) {
      say("setup-feedback", error.message);
    } finally {
      button.disabled = false;
    }
  });
  api("/v1/admin/session/me").then(signedIn).catch(async () => {
    const { available } = await api("/v1/admin/setup").catch(() => ({ available: false }));
    byId("first-setup").hidden = !available;
    byId("sign-in").hidden = available;
  });
})();
`;
