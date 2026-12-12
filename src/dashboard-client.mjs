// Keep the browser script as source text so Wrangler cannot inject Worker helpers into it.
export const dashboardScript = String.raw`(function startDashboard() {
  const byId = id => document.getElementById(id);
  const editor = byId("editor");
  const form = byId("dialog-form");
  const state = { user: null, next: null, search: "", backupNext: null, backupSearch: "",
    sfuNext: null, sfuSearch: "", today: "", tab: "websites" };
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
      const operations = controls(action("Chi tiết", () => editSite(site.domain)));
      const version = element("div", site.installed_version?.slice(0, 12) || "—");
      if (site.requested_version) version.append(element("div", upgradeStatus(site.update_error), "hint"));
      if (site.connected && result.release && site.installed_version !== result.release.version &&
          (!site.requested_version || ["failed", "release"].includes(site.update_error))) {
        operations.append(action(site.requested_version ? "Thử nâng cấp lại" : "Nâng cấp", async () => {
          const update = await api(sitePath(site.domain) + "/update", "POST");
          await showSites();
          say("main-feedback", update.current ? "Website đã ở phiên bản mới nhất." : "Đã yêu cầu nâng cấp " + site.domain + ". VPS sẽ cập nhật khi không có buổi Live.", true);
        }, "primary"));
      }
      row.append(cell("Tên miền", site.domain), cell("Đăng ký", date(site.registered_on)),
        cell("Hết hạn", site.expires_on ? date(site.expires_on) : "Không giới hạn"),
        cell("Trạng thái", element("span", status[0], "status " + status[1])),
        cell("Phiên bản", version), cell("Thao tác", operations));
      list.append(row);
    }
    byId("sites-empty").hidden = Boolean(list.children.length);
    byId("more-sites").hidden = !state.next;
  }

  function upgradeStatus(error) {
    return { busy: "Đang đợi VPS rảnh", failed: "Nâng cấp lỗi", release: "Gói cập nhật chưa khớp" }[error] || "Đã yêu cầu nâng cấp";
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
        element("p", "Công bố gói đã dựng và ký. Sau đó dùng nút Nâng cấp ở danh sách Website.", "hint"),
      ], { label: "Công bố phiên bản", async run(data) {
        await api("/v1/admin/release", "PUT", Object.fromEntries(data));
        closeEditor();
        await showSites();
        say("main-feedback", "Đã công bố bản phát hành.", true);
      } });
    });
  }

  function connectionState(state, checkedAt) {
    const labels = { online: "Kết nối tốt", offline: "Mất kết nối", retry: "Chờ kiểm tra lại" };
    const tone = { online: "ok", offline: "off", retry: "warn" };
    const entry = element("div");
    entry.append(element("span", labels[state] || "Chưa kiểm tra", "status " + (tone[state] || "warn")));
    if (checkedAt) entry.append(element("div", timestamp(checkedAt), "hint"));
    return entry;
  }

  function connectionError(result, message) {
    return result.httpStatus ? message + " HTTP " + result.httpStatus + "." : message;
  }

  function emptyRow(columns, message) {
    const row = element("tr");
    const entry = cell("", message);
    entry.colSpan = columns;
    row.append(entry);
    return row;
  }

  async function showSFUs(append = false) {
    const params = new URLSearchParams({ q: state.sfuSearch, ...(append && state.sfuNext ? { after: state.sfuNext } : {}) });
    const { items, next } = await api("/v1/admin/sfus?" + params);
    state.sfuNext = next;
    const list = byId("sfu-list");
    if (!append) list.replaceChildren();
    for (const sfu of items) {
      const path = "/v1/admin/sfus/" + encodeURIComponent(sfu.appId);
      const row = element("tr");
      const identity = element("div", sfu.name);
      if (sfu.name !== sfu.appId) identity.append(element("div", sfu.appId, "hint"));
      const status = connectionState(sfu.state, sfu.checkedAt);
      if (sfu.enabled === 0) status.append(element("div", "Đã tắt nhận lớp", "hint"));
      const limit = sfu.monthlyLimitGB ?? 1000;
      const usage = sfu.usedBytes == null ? "—" : new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 }).format(sfu.usedBytes / 1e9);
      const operations = controls(action("Sửa / Gán website", () => editSFU(sfu)), action("Kiểm tra", async () => {
        const result = await api(path + "/check", "POST", {});
        await showSFUs();
        say("main-feedback", result.state === "online" ? "Kết nối SFU thành công." : connectionError(result, "SFU chưa kết nối được."), result.state === "online");
      }));
      if (!sfu.domain) operations.append(action("Xóa", async () => {
        if (!window.confirm("Xóa SFU " + sfu.name + " khỏi Meet API?")) return;
        await api(path, "DELETE");
        await showSFUs();
      }));
      row.append(cell("Ứng dụng", identity), cell("Website", sfu.domain || "Chưa gán"), cell("Kết nối", status),
        cell("Lớp", (sfu.activeRooms ?? "—") + " / " + (sfu.roomLimit || "không giới hạn")),
        cell("GB/tháng", usage + " / " + limit), cell("Thao tác", operations));
      list.append(row);
    }
    if (!list.children.length) list.append(emptyRow(6, "Chưa có ứng dụng SFU phù hợp."));
    byId("more-sfus").hidden = !next;
  }

  async function editSFU(sfu = {}) {
    if (sfu.domain && sfu.enabled == null) {
      const site = await api(sitePath(sfu.domain));
      const current = site.sfus.find(provider => provider.appId === sfu.appId);
      if (current) sfu = { ...sfu, enabled: Number(current.enabled), weight: current.weight };
    }
    const siteField = field("Website được cấp", "domain", { value: sfu.domain || "", autocomplete: "off", placeholder: "Để trống nếu chưa gán" });
    const input = siteField.querySelector("input");
    const options = element("datalist");
    options.id = "sfu-website-options";
    input.setAttribute("list", options.id);
    let searchVersion = 0;
    let searchTimer;
    async function updateSites(query) {
      const version = ++searchVersion;
      const { sites } = await api("/v1/admin/sites?" + new URLSearchParams({ q: query }));
      if (version !== searchVersion) return;
      options.replaceChildren(...sites.map(site => {
        const option = element("option");
        option.value = site.domain;
        return option;
      }));
    }
    input.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => updateSites(input.value).catch(error => say("dialog-feedback", error.message)), 200);
    });
    openEditor(sfu.appId ? "Cloudflare SFU · " + sfu.name : "Thêm Cloudflare SFU", [
      grid(field("Tên hiển thị", "name", { value: sfu.name || "", required: true, maxLength: 100 }),
        field("App ID", "appId", { value: sfu.appId || "", readOnly: !!sfu.appId, required: true, pattern: "[A-Za-z0-9_\\-]{1,128}" }),
        field("App Secret", "appSecret", { type: "password", required: !sfu.appId, autocomplete: "off" }), siteField), options,
      grid(field("Giới hạn lớp đồng thời", "maxRooms", { type: "number", min: 0, max: 10000, value: sfu.roomLimit ?? 0, required: true }),
        field("Hạn mức GB/tháng", "monthlyLimitGB", { type: "number", min: 1, max: 1000000, value: sfu.monthlyLimitGB ?? 1000, required: true }),
        field("Trọng số", "weight", { type: "number", min: 1, max: 100, value: sfu.weight ?? 1, required: true }),
        field("Nhận lớp mới", "enabled", { type: "checkbox", checked: sfu.enabled !== 0 })),
      element("p", "Giới hạn lớp bằng 0 là không giới hạn. Dừng phân lớp mới ở 85% hạn mức lưu lượng ước tính. Muốn gỡ khỏi website, kết thúc lớp, tạm dừng Live và xóa tên miền trong ô Website được cấp.", "hint"),
    ], { label: "Lưu ứng dụng", async run(data) {
      const appId = data.get("appId").trim();
      await api("/v1/admin/sfus/" + encodeURIComponent(appId), "PUT", {
        name: data.get("name"), domain: data.get("domain").trim().toLowerCase(), appSecret: data.get("appSecret"),
        enabled: data.has("enabled"), weight: Number(data.get("weight")),
        monthlyLimitGB: Number(data.get("monthlyLimitGB")), maxRooms: Number(data.get("maxRooms")),
      });
      closeEditor();
      await showSFUs();
      say("main-feedback", "Đã lưu cấu hình Cloudflare SFU.", true);
    } });
    await updateSites("");
  }

  async function editSite(domain, isNew = false) {
    const [site, { nodes: recorderNodes }] = await Promise.all([api(sitePath(domain)), api("/v1/admin/recorders")]);
    const recording = site.recording;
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

    const nodes = [dateFields(site), connection, versions, advanced,
      field("Cho phép sử dụng Live", "siteEnabled", { type: "checkbox", checked: site.enabled })];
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
        ...datesPayload(data), revision: site.revision, enabled: data.has("siteEnabled"),
        recorderIds: data.get("mode") === "cloudflare" ? data.getAll("recorderId") : site.recorderIds,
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

  const weekdays = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];

  async function showBackupSites(append = false) {
    const params = new URLSearchParams({ q: state.backupSearch, ...(append && state.backupNext ? { after: state.backupNext } : {}) });
    const [result, { stores }] = await Promise.all([api("/v1/admin/sites?" + params), api("/v1/admin/backup-stores")]);
    byId("backup-stores").textContent = ["Kho chính", "Kho thứ hai"].map((label, index) => {
      const store = stores.find(item => item.id === (index === 0 ? "primary" : "secondary"));
      return label + " · " + (store?.name ?? (store ? "Đã kết nối" : "Chưa kết nối"));
    }).join("  |  ");
    state.backupNext = result.next;
    const list = byId("backup-site-list");
    if (!append) list.replaceChildren();
    for (const site of result.sites) {
      const schedule = !site.backup_time ? "Theo lịch mặc định" : !site.backup_config && !site.backup_vps ? "Đã tắt lịch" :
        site.backup_time + " · " + (site.backup_weekday == null ? "Hằng ngày" : weekdays[site.backup_weekday]);
      const row = element("tr");
      const operations = controls(action("Xem bản sao", () => backups(site.domain)));
      if (state.user?.role === "admin") operations.append(action("Đặt lịch", () => editBackupSchedule(site.domain)));
      row.append(cell("Tên miền", site.domain), cell("Lịch sao lưu (UTC+7)", schedule),
        cell("Sao lưu VPS gần nhất", timestamp(site.vps_backup_at)), cell("Thao tác", operations));
      list.append(row);
    }
    if (!list.children.length) list.append(emptyRow(4, "Chưa có website phù hợp."));
    byId("more-backups").hidden = !state.backupNext;
  }

  async function editBackupSchedule(domain) {
    const path = sitePath(domain) + "/backup-schedule";
    const { schedule } = await api(path);
    openEditor("Lịch sao lưu · " + domain, [grid(
      choice("Lặp lại", "weekday", [["", "Hằng ngày"], ...weekdays.map((day, index) => [String(index), day])], String(schedule?.weekday ?? "")),
      field("Giờ chạy (UTC+7)", "time", { type: "time", value: schedule?.time ?? "02:00", required: true })),
      grid(field("Sao lưu cấu hình Meet", "config", { type: "checkbox", checked: schedule ? !!schedule.config : true }),
        field("Sao lưu dữ liệu VPS", "vps", { type: "checkbox", checked: schedule ? !!schedule.vps : true })),
      element("p", "VPS nhận lệnh qua lần đồng bộ kế tiếp. Bỏ cả hai ô để tắt lịch. Bạn vẫn có thể tạo bản sao trực tiếp trong Xem bản sao.", "hint"),
    ], { label: "Lưu lịch sao lưu", async run(data) {
      await api(path, "PUT", { time: data.get("time"), weekday: data.get("weekday") === "" ? null : Number(data.get("weekday")),
        config: data.has("config"), vps: data.has("vps") });
      closeEditor();
      await showBackupSites();
      say("main-feedback", "Đã lưu lịch sao lưu cho " + domain + ".", true);
    } });
  }

  async function backups(domain) {
    const path = sitePath(domain) + "/backups";
    const items = element("ul", undefined, "dialog-list");
    const storeField = choice("Kho sao lưu", "store", [["primary", "Kho chính"], ["secondary", "Kho thứ hai"]], "primary");
    const picker = storeField.querySelector("select");
    let cursor = null;
    const more = action("Tải thêm", () => refresh(true));
    async function refresh(append = false) {
      const store = picker.value;
      const params = new URLSearchParams({ store, ...(append && cursor ? { cursor } : {}) });
      const response = await api(path + "?" + params);
      if (store !== picker.value) return;
      for (const option of picker.options) {
        const entry = response.stores.find(item => item.id === option.value);
        option.disabled = !entry;
        option.textContent = (option.value === "primary" ? "Kho chính" : "Kho thứ hai") +
          (entry?.name ? " · " + entry.name : !entry ? " · Chưa kết nối" : "");
      }
      cursor = response.cursor;
      if (!append) items.replaceChildren();
      const size = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
      for (const backup of response.items.sort((a, b) => b.uploaded.localeCompare(a.uploaded))) {
        const li = element("li");
        const text = element("span", (backup.kind === "config" ? "Cấu hình Meet" : "Dữ liệu VPS") +
          " · " + timestamp(Date.parse(backup.uploaded) / 1000) + " · " + size.format(backup.size / 1024) + " KB");
        const link = element("a", "Tải xuống", "button");
        const resource = path + "/" + backup.kind + "/" + encodeURIComponent(backup.name);
        link.href = resource + "?store=" + store;
        li.append(text, link);
        if (backup.kind === "config" && state.user?.role === "admin") {
          li.append(action("Phục hồi", async () => {
            if (!window.confirm("Phục hồi cấu hình Meet từ bản sao này cho " + domain + "?")) return;
            await api(resource + "/restore?store=" + store, "POST", { confirmDomain: domain });
            say("dialog-feedback", "Đã phục hồi cấu hình từ R2.", true);
          }));
        }
        if (state.user?.role === "admin") li.append(action("Xóa", async () => {
          const name = store === "primary" ? "Kho chính" : "Kho thứ hai";
          if (!window.confirm("Xóa vĩnh viễn bản sao ngày " + timestamp(Date.parse(backup.uploaded) / 1000) + " ở " + name + "?")) return;
          await api(resource + "?store=" + store, "DELETE", { confirmName: backup.name });
          await refresh();
          say("dialog-feedback", "Đã xóa bản sao trong " + name + ".", true);
        }));
        items.append(li);
      }
      if (!items.children.length) items.append(element("li", "Chưa có bản sao trong R2.", "muted"));
      more.hidden = !cursor;
    }
    picker.addEventListener("change", () => refresh().catch(error => say("dialog-feedback", error.message)));
    openEditor("Sao lưu R2 · " + domain, [controls(action("Sao lưu cấu hình", async () => {
      const copy = await api(path, "POST", { kind: "config" });
      await refresh();
      const missing = copy.mirrorEnabled && !copy.mirrored;
      say("dialog-feedback", missing ? "Đã lưu vào kho chính. Kho thứ hai tạm lỗi, lịch sao lưu sẽ thử lại." :
        copy.mirrored ? "Đã sao lưu cấu hình vào cả hai kho." : "Đã sao lưu cấu hình vào kho chính.", !missing);
    }, "primary"), action("Yêu cầu sao lưu VPS", async () => {
      await api(path, "POST", { kind: "vps" });
      say("dialog-feedback", "Đã gửi yêu cầu. VPS sẽ xử lý ở lần đồng bộ sao lưu tiếp theo.", true);
    })), storeField, items, element("p", "Bản dữ liệu VPS được mã hóa. Tải bản sao và dùng lệnh phục hồi với khóa giải mã của VPS.", "hint"), controls(more)]);
    await refresh();
  }

  async function showRecorders() {
    const { nodes } = await api("/v1/admin/recorders");
    const list = byId("recorder-list");
    list.replaceChildren();
    if (!nodes.length) {
      const row = element("tr");
      const empty = cell("Máy ghi", "Chưa có máy ghi.");
      empty.colSpan = 6;
      row.append(empty);
      list.append(row);
    }
    for (const node of nodes) {
      const row = element("tr");
      const operations = controls();
      if (state.user.role === "admin") operations.append(action("Phân phối website", () => recorderSites(node)), action("Kiểm tra", async () => {
        const result = await api("/v1/admin/recorders/" + node.id + "/check", "POST", {});
        await showRecorders();
        say("main-feedback", result.state === "online" ? "Máy ghi đang kết nối." : connectionError(result, "Máy ghi chưa phản hồi."), result.state === "online");
      }), action("Giới hạn", () => recorderCapacity(node)));
      if (state.user.role === "admin" && node.assigned_count === 0) operations.append(action("Xóa", async () => {
        if (!window.confirm("Xóa máy ghi " + node.name + " khỏi danh sách?")) return;
        await api("/v1/admin/recorders/" + node.id, "DELETE");
        await showRecorders();
      }));
      const status = connectionState(node.state, node.checkedAt);
      if (!node.enabled) status.append(element("div", "Đã tắt nhận lượt ghi", "hint"));
      row.append(cell("Máy ghi", node.name), cell("Địa chỉ HTTPS", node.origin),
        cell("Website được cấp", String(node.assigned_count)), cell("Kết nối", status),
        cell("Lớp ghi", (node.active ?? "—") + " / " + (node.capacity ?? "—")), cell("Thao tác", operations));
      list.append(row);
    }
  }

  function recorderCapacity(node) {
    openEditor("Giới hạn máy ghi · " + node.name, [grid(
      field("Lớp ghi đồng thời", "limit", { type: "number", min: 0, max: 100, placeholder: "Giữ giới hạn hiện tại", value: node.capacity ?? "" }),
      field("Nhận lượt ghi mới", "enabled", { type: "checkbox", checked: !!node.enabled })),
      element("p", "Giới hạn bằng 0 sẽ dừng nhận lượt ghi mới. Các lượt đã được cấp giữ máy ghi khi hoàn tất.", "hint")],
    { label: "Lưu giới hạn", async run(data) {
      const path = "/v1/admin/recorders/" + node.id;
      if (data.get("limit") !== "" && Number(data.get("limit")) !== node.capacity) {
        await api(path + "/check", "POST", { limit: Number(data.get("limit")) });
      }
      await api(path, "PUT", { enabled: data.has("enabled") });
      closeEditor();
      await showRecorders();
      say("main-feedback", "Đã lưu cấu hình máy ghi.", true);
    } });
  }

  async function recorderSites(node) {
    const path = "/v1/admin/recorders/" + node.id + "/sites";
    const search = field("Tìm tên miền", "q", { type: "search" });
    const list = element("div", undefined, "resource-list");
    const changes = new Map();
    let next = null;
    let query = "";
    const more = action("Tải thêm", () => refresh(true));
    async function refresh(append = false) {
      if (!append) query = search.querySelector("input").value.trim();
      const params = new URLSearchParams({ q: query, ...(append && next ? { after: next } : {}) });
      const data = await api(path + "?" + params);
      next = data.next;
      if (!append) list.replaceChildren();
      for (const site of data.sites) {
        const assigned = !!site.assigned;
        const label = site.domain + (assigned && site.enabled ? " · Cần tạm dừng Live để gỡ" : "");
        const row = field(label, "domain", { type: "checkbox", checked: changes.get(site.domain)?.assigned ?? assigned,
          disabled: assigned && !!site.enabled });
        const input = row.querySelector("input");
        input.addEventListener("change", () => {
          if (input.checked === assigned) changes.delete(site.domain);
          else changes.set(site.domain, { domain: site.domain, revision: site.revision, assigned: input.checked });
        });
        list.append(row);
      }
      if (!list.children.length) list.append(element("p", "Chưa có website phù hợp.", "muted"));
      more.hidden = !next;
    }
    openEditor("Phân phối máy ghi · " + node.name, [search, controls(action("Tìm", () => refresh())), list, controls(more),
      element("p", "Sau khi cấp máy, chọn chế độ Máy ghi đã cấp và kho video trong Chi tiết của từng website để bật ghi hình.", "hint")],
    { label: "Lưu phân phối", async run() {
      const pending = [...changes.values()];
      if (!pending.length) return say("dialog-feedback", "Chưa có thay đổi.", true);
      const errors = [];
      for (let i = 0; i < pending.length; i += 5) {
        const data = await api(path, "PUT", { changes: pending.slice(i, i + 5) });
        for (const result of data.results) {
          changes.delete(result.domain);
          if (result.error) errors.push(result.domain + " — " + result.error);
        }
      }
      await Promise.all([showRecorders(), refresh()]);
      say("dialog-feedback", errors.length ? errors.join("\n") : "Đã lưu phân phối máy ghi.", !errors.length);
    } });
    await refresh();
  }

  function recorderGuide() {
    const address = location.origin;
    const instructions = element("ol", undefined, "resource-list");
    for (const line of [
      "Máy ghi Cloudflare. Triển khai Worker ghi hình của Meet Server từ runtime/cloud-recorder. Đặt RECORDER_SECRET ở Worker ghi hình rồi nhập cùng mã tại Thêm máy ghi.",
      "Địa chỉ HTTPS. Có thể dùng " + address + " nếu Cloudflare định tuyến riêng /request và /capacity tới Worker ghi hình. Nếu cần nhiều máy ghi hoặc tên miền độc lập với Meet API, dùng tên miền phụ riêng cho từng Worker.",
      "Máy Windows 10/11 x64. Trong trung tâm Meet Server có chức năng Cụm máy ghi, tạo mã đăng ký rồi tải và chạy EXE của trung tâm. Nhập địa chỉ HTTPS của trung tâm đó và mã đăng ký khi được hỏi.",
      "Máy Ubuntu 22.04/24.04 x64. Tải bộ cài từ trung tâm Cụm máy ghi, chạy lệnh dưới đây và nhập mã khi được hỏi. Thay recorder.example.org bằng địa chỉ HTTPS của trung tâm.",
    ]) instructions.append(element("li", line));
    const command = element("pre");
    command.append(element("code", "curl -fsSLo meet-recorder-install.sh https://recorder.example.org/api/recorder-agent/install.sh\nsudo bash meet-recorder-install.sh --server https://recorder.example.org"));
    const upstream = element("a", "Tài liệu Meet Server");
    upstream.href = "https://github.com/lehuunghi/meet-server#10-m%C3%A1y-ghi-windowsubuntu";
    upstream.target = "_blank";
    upstream.rel = "noopener noreferrer";
    openEditor("Hướng dẫn cài đặt máy ghi", [instructions, command,
      element("p", "Mã đăng ký của máy Windows/Ubuntu do trung tâm Cụm máy ghi cấp. Meet API chỉ phân phối các máy ghi Cloudflare đã khai báo ở mục này.", "hint"), upstream]);
  }

  function recorderEditor() {
    const secret = field("Mã máy ghi (RECORDER_SECRET)", "secret", { type: "password", required: true, pattern: "[a-f0-9]{64}", autocomplete: "off" });
    const input = secret.querySelector("input");
    openEditor("Thêm máy ghi", [
      field("Tên máy ghi", "name", { required: true, maxLength: 100 }),
      field("Địa chỉ HTTPS", "origin", { type: "url", required: true }),
      secret, controls(action("Tạo mã mới", () => {
        if (input.value && !window.confirm("Thay mã đang nhập bằng mã ngẫu nhiên mới?")) return;
        input.value = Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, "0")).join("");
      }), action("Sao chép mã", async () => {
        if (!input.value || !input.checkValidity()) throw new Error("Nhập hoặc tạo mã máy ghi trước.");
        await navigator.clipboard.writeText(input.value);
        say("dialog-feedback", "Đã sao chép mã máy ghi.", true);
      }), action("Hướng dẫn cài đặt", () => {
        if (form.querySelector('input[name="name"]').value || form.querySelector('input[name="origin"]').value || input.value) {
          if (!window.confirm("Mở hướng dẫn và bỏ thông tin chưa lưu?")) return;
        }
        recorderGuide();
      })),
      element("p", "Đặt cùng mã trên Worker ghi hình. Meet API tự cấp khóa riêng cho mỗi website sau khi phân phối.", "hint"),
    ], { label: "Lưu máy ghi", async run(data) {
      const node = await api("/v1/admin/recorders", "POST", Object.fromEntries(data));
      await showRecorders();
      await recorderSites(node);
      say("dialog-feedback", "Đã thêm máy ghi. Chọn website được cấp.", true);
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
      await showBackupSites();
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
    for (const section of ["websites", "backups", "accounts", "settings"]) {
      byId(section).hidden = section !== tab;
      byId(section + "-tab").setAttribute("aria-current", section === tab ? "page" : "false");
    }
    say("main-feedback");
    if (tab === "accounts") await showAccounts();
    else if (tab === "backups") await showBackupSites();
    else if (tab === "settings") await Promise.all([showRecorders(), ...(state.user.role === "admin" ? [showSFUs()] : [])]);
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
    byId("sfu-settings").hidden = user.role !== "admin";
    byId("restore-button").hidden = user.role !== "admin";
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
  bind("recorder-guide", recorderGuide);
  bind("new-sfu", () => editSFU());
  bind("more-sfus", () => showSFUs(true));
  bind("more-backups", () => showBackupSites(true));
  bind("backups-tab", () => showTab("backups"));
  bind("websites-tab", () => showTab("websites"));
  bind("accounts-tab", () => showTab("accounts"));
  bind("settings-tab", () => showTab("settings"));
  bind("more-sites", () => showSites(true));
  bind("restore-button", restore);
  for (const [id, key, refresh] of [["sfu-search", "sfuSearch", showSFUs], ["backup-search", "backupSearch", showBackupSites]]) {
    byId(id).addEventListener("submit", async event => {
      event.preventDefault();
      state[key] = new FormData(event.currentTarget).get("q");
      try { await refresh(); } catch (error) { say("main-feedback", error.message); }
    });
  }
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
