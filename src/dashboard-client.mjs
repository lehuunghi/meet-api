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
        cell("Phiên bản", site.installed_version?.slice(0, 12) || "—"), cell("Sao lưu VPS", timestamp(site.vps_backup_at)),
        cell("Thao tác", controls(action("Chi tiết", () => editSite(site.domain)), action("Sao lưu", () => backups(site.domain)))));
      list.append(row);
    }
    byId("sites-empty").hidden = Boolean(list.children.length);
    byId("more-sites").hidden = !state.next;
  }

  function dateFields(site = {}) {
    return grid(field("Ngày đăng ký", "registeredOn", { type: "date", required: true, value: site.registeredOn || state.today }),
      field("Ngày hết hạn", "expiresOn", { type: "date", value: site.expiresOn || "" }));
  }

  function datesPayload(data) {
    return { registeredOn: data.get("registeredOn"), expiresOn: data.get("expiresOn") || null };
  }

  function addSite() {
    openEditor("Thêm website", [field("Tên miền", "domain", { required: true }), dateFields()], {
      label: "Tạo website",
      async run(data) {
        const domain = String(data.get("domain")).trim().toLowerCase();
        await api(sitePath(domain), "POST", datesPayload(data));
        await showSites();
        await editSite(domain, true);
      },
    });
  }

  function repeatFields(items, makeFields, label, limit) {
    const list = element("div", undefined, "resource-list");
    function add(value) {
      const row = element("div", undefined, "resource-row");
      row.append(makeFields(value), controls(action("Bỏ dòng", () => row.remove())));
      list.append(row);
    }
    for (const item of items) add(item);
    const button = action(label, () => {
      if (list.children.length >= limit) throw new Error("Đã đạt giới hạn " + limit + " mục.");
      add({});
    });
    return {
      list,
      button,
      values() {
        return Array.from(list.children, row => Object.fromEntries(Array.from(row.querySelectorAll("input"), input =>
          [input.name, input.type === "checkbox" ? input.checked : input.value])));
      },
    };
  }

  function publishRelease() {
    return api("/v1/admin/release").then(({ release }) => {
      openEditor("Phiên bản website", [
        field("Commit gói cài đã ký", "version", { required: true, minLength: 40, maxLength: 40, value: release?.version || "" }),
        field("Địa chỉ install.sh", "installUrl", { required: true, type: "url", value: release?.installUrl || "" }),
        element("p", "Công bố gói đã dựng và ký. Yêu cầu cập nhật từng VPS trong Chi tiết website.", "hint"),
      ], { label: "Công bố phiên bản", async run(data) {
        await api("/v1/admin/release", "PUT", Object.fromEntries(data));
        closeEditor();
        say("main-feedback", "Đã công bố bản phát hành.", true);
      } });
    });
  }

  async function editSite(domain, isNew = false) {
    const [site, { nodes: recorderNodes }] = await Promise.all([api(sitePath(domain)), api("/v1/admin/recorders")]);
    const recording = site.recording;
    const sfu = element("details");
    const sfus = repeatFields(site.sfus, item => grid(
      field("SFU App ID", "appId", { value: item.appId || "" }),
      field("App Secret", "appSecret", { type: "password", autocomplete: "off" }),
      field("Trọng số", "weight", { type: "number", min: 1, max: 100, value: item.weight || 1 }),
      field("Nhận phiên mới", "enabled", { type: "checkbox", checked: item.enabled ?? true })), "Thêm SFU", 12);
    sfu.append(element("summary", "Cloudflare SFU (" + site.sfus.length + ")"), sfus.list, controls(sfus.button),
      element("p", "Dòng đầu là SFU chính. Để trống App Secret để giữ khóa đã lưu. Tạm dừng Live trước khi bỏ SFU.", "hint"));
    const advanced = element("details");
    const recorders = repeatFields(recording.recorders, node => grid(
      field("Địa chỉ máy ghi Cloudflare", "origin", { type: "url", value: node.origin || "" }),
      field("Token máy ghi", "token", { type: "password", autocomplete: "off" })), "Thêm máy ghi", 8);
    const modes = [["none", "Không ghi"], ["browser", "Trình duyệt"], ["cluster", "Cụm máy ghi cục bộ"], ["cloudflare", "Máy ghi đã cấp (Cloudflare)"]];
    const mode = choice("Chế độ ghi", "mode", modes, recording.mode);
    const recorderPanel = element("div", undefined, "resource-list");
    const available = element("fieldset", undefined, "resource-list");
    available.append(element("legend", "Máy ghi được cấp"));
    const orderedNodes = [...site.recorderIds.map(id => recorderNodes.find(node => node.id === id)).filter(Boolean),
      ...recorderNodes.filter(node => !site.recorderIds.includes(node.id))];
    for (const node of orderedNodes) {
      available.append(field(node.name + " · " + node.origin, "recorderId", {
        type: "checkbox", value: node.id, checked: site.recorderIds.includes(node.id),
      }));
    }
    if (!recorderNodes.length) available.append(element("p", "Thêm máy ghi trong mục Cài đặt.", "hint"));
    const legacy = element("details");
    legacy.append(element("summary", "Kết nối máy ghi bằng mã riêng"), recorders.list, controls(recorders.button));
    const synchronize = () => { recorderPanel.hidden = mode.querySelector("select").value !== "cloudflare"; };
    mode.addEventListener("change", synchronize);
    recorderPanel.append(available, legacy);
    synchronize();
    advanced.append(element("summary", "Máy ghi và R2 video"),
      grid(mode,
        field("Ngày giữ video", "retentionDays", { type: "number", min: "1", max: "3650", value: String(recording.retentionDays) }),
        field("R2 Account ID", "r2Account", { value: recording.storage?.account || "" }),
        field("R2 Bucket", "r2Bucket", { value: recording.storage?.bucket || "" }),
        field("R2 Access Key", "r2Access", { type: "password", autocomplete: "off" }),
        field("R2 Secret Key", "r2Secret", { type: "password", autocomplete: "off" })), recorderPanel,
      element("p", "Khóa đã lưu được giữ khi bạn để ô khóa trống.", "hint"));

    const connection = element("details");
    connection.open = true;
    const setupCode = element("div", undefined, "resource-list");
    async function issueCode() {
      const result = await api(sitePath(domain) + "/setup-code", "POST");
      site.revision = result.revision;
      const code = field("Mã website", "setupCodeDisplay", { readOnly: true, value: result.code, autocomplete: "off" });
      const setup = element("a", "Mở trang khởi tạo");
      setup.href = "https://" + domain + "/setup#token=" + result.code;
      setup.target = "_blank";
      setup.rel = "noopener noreferrer";
      setupCode.replaceChildren(code, controls(action("Sao chép mã", async () => {
        await navigator.clipboard.writeText(result.code);
        say("dialog-feedback", "Đã sao chép mã website.", true);
      }), setup), element("p", "Dùng một lần, có hiệu lực đến " + timestamp(result.expiresAt) + ".", "hint"));
    }
    connection.append(element("summary", "Kết nối website"),
      grid(field("Meet API", "apiOrigin", { readOnly: true, value: site.connection.origin }),
        field("ID website", "siteId", { readOnly: true, value: site.id })),
      element("p", site.connected ? "VPS đã kết nối." : "Chạy bộ cài với tên miền này để VPS tự kết nối.", "hint"),
      element("p", "Dùng mã website ở trang /setup để tạo tài khoản quản trị đầu tiên.", "hint"));
    if (state.user?.role === "admin" && site.enabled && !site.expired) {
      connection.append(controls(action("Tạo mã website", issueCode, "primary")), setupCode);
    }
    if (state.user?.role === "admin") connection.append(controls(action("Đổi tên miền", () => renameSite(site))));
    const backup = element("details");
    backup.append(element("summary", "Sao lưu R2"),
      element("p", "Kho R2 sao lưu: " + (site.storage.backupBucket || "Chưa khai báo tên kho"), "hint"),
      element("p", "Meet API sao lưu cấu hình mỗi ngày và lưu bản sao theo tên miền. Có thể yêu cầu tạo bản sao VPS trong mục Sao lưu.", "hint"),
      grid(field("Tự động sao lưu dữ liệu VPS", "backupAutomatic", { type: "checkbox", checked: site.backup.automatic }),
        field("Chu kỳ sao lưu VPS (giờ)", "backupIntervalHours", {
          type: "number", min: 1, max: 168, required: true, value: site.backup.intervalHours,
        })));
    const versions = element("details");
    const version = site.version;
    versions.append(element("summary", "Phiên bản website"),
      element("p", "Đã cài: " + (version.installed?.slice(0, 12) || "Chưa báo phiên bản") +
        " · Mới nhất: " + (version.release?.version.slice(0, 12) || "Chưa công bố")),
      element("p", "Kết nối gần nhất: " + timestamp(version.lastSeen), "hint"));
    if (version.requested) versions.append(element("p", "Đã yêu cầu cập nhật " + version.requested.slice(0, 12), "hint"));
    if (version.error) versions.append(element("p", {
      busy: "VPS đang có buổi Live hoặc đang bảo trì, hệ thống sẽ thử lại.",
      failed: "VPS báo cập nhật chưa thành công.",
      release: "Gói tải xuống chưa khớp bản phát hành đã ký.",
    }[version.error] || "VPS báo lỗi khi cập nhật.", "hint"));
    if (site.connected && version.release && version.installed !== version.release.version) {
      versions.append(controls(action("Cập nhật phiên bản mới nhất", async () => {
        await api(sitePath(domain) + "/update", "POST");
        await editSite(domain);
        say("dialog-feedback", "Đã gửi yêu cầu cập nhật đến VPS.", true);
      }, "primary")));
    }

    const nodes = [dateFields(site), connection, versions, sfu, advanced, backup,
      field("Cho phép sử dụng Live", "siteEnabled", { type: "checkbox", checked: site.enabled })];
    if (!site.enabled) nodes.push(field("Xác nhận thay ứng dụng SFU chính khi website đang tạm dừng",
      "replaceApp", { type: "checkbox" }));
    if (site.connected) {
      nodes.push(controls(action("Thu hồi kết nối VPS", async () => {
        if (!window.confirm("Thu hồi kết nối của " + domain + "? VPS sẽ cần xác minh lại tên miền.")) return;
        await api(sitePath(domain) + "/reset", "POST");
        closeEditor();
        await showSites();
      })));
    }
    if (state.user?.role === "admin" && !site.connected && !site.enabled) {
      nodes.push(controls(action("Xóa website", () => deleteSite(site))));
    }
    openEditor(domain, nodes, { label: "Lưu website", async run(data) {
      const payload = {
        ...datesPayload(data), revision: site.revision, enabled: data.has("siteEnabled"), replaceApp: data.has("replaceApp"),
        backup: { automatic: data.has("backupAutomatic"), intervalHours: Number(data.get("backupIntervalHours")) },
        recorderIds: data.get("mode") === "cloudflare" ? data.getAll("recorderId") : site.recorderIds,
        sfus: sfus.values().filter(item => item.appId).map(item => ({ ...item, weight: Number(item.weight) })),
        recording: { mode: data.get("mode"), retentionDays: Number(data.get("retentionDays")) || 30,
          recorders: recorders.values().filter(item => item.origin) },
      };
      if (data.get("r2Bucket")) payload.recording.storage = { account: data.get("r2Account"), bucket: data.get("r2Bucket"),
        access: data.get("r2Access"), secret: data.get("r2Secret") };
      await api(sitePath(domain), "PUT", payload);
      await showSites();
      await editSite(domain);
      say("dialog-feedback", "Đã lưu " + domain + ".", true);
    } });
    if (isNew && state.user?.role === "admin") {
      await issueCode();
      say("dialog-feedback", "Đã tạo website và cấp mã khởi tạo.", true);
    }
  }

  function renameSite(site) {
    openEditor("Đổi tên miền " + site.domain, [
      field("Tên miền mới", "domain", { required: true, autocomplete: "off" }),
      element("p", "Sao lưu, kết thúc các buổi Live và thu hồi kết nối VPS cũ trước khi đổi. Sau đó trỏ tên miền mới, cài VPS đích và phục hồi dữ liệu.", "hint"),
      controls(action("Quay lại", () => editSite(site.domain))),
    ], { label: "Đổi tên miền", async run(data) {
      const next = String(data.get("domain")).trim().toLowerCase();
      const result = await api(sitePath(site.domain) + "/rename", "POST", { domain: next });
      await showSites();
      await editSite(result.domain);
      say("dialog-feedback", "Đã đổi tên miền. Dùng tên miền mới để kết nối VPS.", true);
    } });
  }

  function deleteSite(site) {
    openEditor("Xóa website " + site.domain, [
      element("p", "Xóa vĩnh viễn website khỏi Meet API và toàn bộ bản sao R2 của website này.", "hint"),
      field("Nhập lại tên miền để xác nhận", "confirmDomain", { required: true, autocomplete: "off" }),
      controls(action("Quay lại", () => editSite(site.domain))),
    ], { label: "Xóa website và bản sao", async run(data) {
      await api(sitePath(site.domain), "DELETE", { confirmDomain: String(data.get("confirmDomain")).trim().toLowerCase() });
      closeEditor();
      await showSites();
      say("main-feedback", "Đã xóa " + site.domain + " và các bản sao R2.", true);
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
        if (backup.kind === "config" && state.user?.role === "admin") {
          li.append(action("Phục hồi", async () => {
            if (!window.confirm("Phục hồi cấu hình Meet từ bản sao này cho " + domain + "?")) return;
            await api(link.getAttribute("href") + "/restore", "POST", { confirmDomain: domain });
            say("dialog-feedback", "Đã phục hồi cấu hình từ R2.", true);
          }));
        }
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
    })), items, element("p", "Bản dữ liệu VPS được mã hóa. Tải bản sao và dùng lệnh phục hồi với khóa giải mã của VPS.", "hint"), controls(more)]);
    await refresh();
  }

  async function showRecorders() {
    const { nodes } = await api("/v1/admin/recorders");
    const list = byId("recorder-list");
    list.replaceChildren();
    if (!nodes.length) {
      const row = element("tr");
      const empty = cell("Máy ghi", "Chưa có máy ghi.");
      empty.colSpan = 3;
      row.append(empty);
      list.append(row);
    }
    for (const node of nodes) {
      const row = element("tr");
      const operations = controls();
      if (state.user.role === "admin") operations.append(action("Xóa", async () => {
        if (!window.confirm("Xóa máy ghi " + node.name + " khỏi danh sách?")) return;
        await api("/v1/admin/recorders/" + node.id, "DELETE");
        await showRecorders();
      }));
      row.append(cell("Máy ghi", node.name), cell("Địa chỉ HTTPS", node.origin), cell("Thao tác", operations));
      list.append(row);
    }
  }

  function recorderEditor() {
    openEditor("Thêm máy ghi", [
      field("Tên máy ghi", "name", { required: true, maxLength: 100 }),
      field("Địa chỉ HTTPS", "origin", { type: "url", required: true }),
      field("RECORDER_SECRET", "secret", { type: "password", required: true, pattern: "[a-f0-9]{64}", autocomplete: "off" }),
      element("p", "Meet API tự cấp khóa riêng cho từng website được phân công.", "hint"),
    ], { label: "Lưu máy ghi", async run(data) {
      await api("/v1/admin/recorders", "POST", Object.fromEntries(data));
      closeEditor();
      await showRecorders();
      say("main-feedback", "Đã thêm máy ghi.", true);
    } });
  }

  function restore() {
    openEditor("Khôi phục cấu hình website", [
      field("Tệp cấu hình Meet", "file", { type: "file", accept: ".json,application/json", required: true }),
      element("p", "Dùng bản sao cấu hình đã tải xuống cho tên miền chưa có trên Worker này.", "hint"),
    ], { label: "Khôi phục", async run(data) {
      const file = data.get("file");
      if (file.size > 131072) throw new Error("Tệp cấu hình vượt quá 128 KB.");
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
    for (const section of ["websites", "accounts", "settings"]) {
      byId(section).hidden = section !== tab;
      byId(section + "-tab").setAttribute("aria-current", section === tab ? "page" : "false");
    }
    say("main-feedback");
    if (tab === "accounts") await showAccounts();
    else if (tab === "settings") await showRecorders();
    else await showSites();
  }

  async function signedIn(user) {
    state.user = user;
    byId("first-setup").hidden = true;
    byId("sign-in").hidden = true;
    byId("header-actions").hidden = false;
    byId("nav").hidden = user.mustChange;
    byId("accounts-tab").hidden = user.role !== "admin";
    byId("publish-release").hidden = user.role !== "admin";
    byId("new-recorder").hidden = user.role !== "admin";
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
  bind("new-site", addSite);
  bind("publish-release", publishRelease);
  bind("new-account", () => accountEditor());
  bind("new-recorder", recorderEditor);
  bind("websites-tab", () => showTab("websites"));
  bind("accounts-tab", () => showTab("accounts"));
  bind("settings-tab", () => showTab("settings"));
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
