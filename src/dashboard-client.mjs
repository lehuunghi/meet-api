// Keep the browser script as source text so Wrangler cannot inject Worker helpers into it.
export const dashboardScript = String.raw`(function startDashboard() {
  const byId = id => document.getElementById(id);
  const editor = byId("editor");
  const form = byId("dialog-form");
  const state = { user: null, next: null, search: "", backupNext: null, backupSearch: "",
    sfuNext: null, sfuSearch: "", recorderNext: null, recorderSearch: "", today: "", tab: "websites" };
  let openWebsiteRow;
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

  const connectionMessage = "Chưa kết nối được với Meet API. Vui lòng thử lại.";
  const connectionErrorStatus = error => error.status === 0 || error.status >= 500;
  const apiError = (message, status) => Object.assign(new Error(message), { status });

  async function api(path, method = "GET", body) {
    const options = {
      method, credentials: "same-origin",
      ...(method === "GET" ? { signal: AbortSignal.timeout?.(12000) } : {}),
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    };
    const response = await fetch(path, options).catch(() => { throw apiError(connectionMessage, 0); });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw apiError(data?.error || "Yêu cầu chưa hoàn tất.", response.status);
    }
    if (data === null) throw apiError(connectionMessage, 502);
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
    if (!append) {
      openWebsiteRow = undefined;
      list.replaceChildren();
    }
    for (const site of result.sites) {
      const status = site.expired ? ["Hết hạn", "off"] :
        !site.enabled ? ["Tạm dừng", "off"] :
        !site.connected ? ["Chờ kết nối", "warn"] : ["Đang hoạt động", "ok"];
      list.append(...websiteRows(site, status));
    }
    byId("sites-empty").hidden = Boolean(list.children.length);
    byId("more-sites").hidden = !state.next;
  }

  function renderWebsiteVersion(target, { installed, requested, error }) {
    target.replaceChildren(element("span", installed?.slice(0, 12) || "—", "version-id"));
    if (requested) target.append(element("span", upgradeStatus(error), "version-state"));
  }

  function websiteRows(site, status) {
    const row = element("tr", undefined, "website-row");
    const extras = element("tr", undefined, "website-extras");
    const panel = element("div", undefined, "website-quick");
    const trigger = element("button", undefined, "website-toggle");
    const chevron = element("span", undefined, "chevron");
    chevron.setAttribute("aria-hidden", "true");
    trigger.append(chevron, element("span", site.domain));
    trigger.type = "button";
    trigger.setAttribute("aria-expanded", "false");
    panel.id = "website-quick-" + site.domain;
    trigger.setAttribute("aria-controls", panel.id);
    extras.hidden = true;
    const extraCell = cell("", panel);
    extraCell.colSpan = 5;
    extras.append(extraCell);
    const version = element("div", undefined, "site-version");
    renderWebsiteVersion(version, { installed: site.installed_version, requested: site.requested_version, error: site.update_error });

    function close() {
      trigger.setAttribute("aria-expanded", "false");
      extras.hidden = true;
      row.classList.remove("is-expanded");
    }

    trigger.addEventListener("click", async () => {
      const wasOpen = openWebsiteRow?.trigger === trigger;
      openWebsiteRow?.close();
      openWebsiteRow = undefined;
      if (wasOpen) return;
      const entry = { trigger, close };
      openWebsiteRow = entry;
      row.classList.add("is-expanded");
      trigger.setAttribute("aria-expanded", "true");
      extras.hidden = false;
      const load = async () => {
        entry.retry = undefined;
        panel.replaceChildren(element("p", "Đang tải cấu hình…", "hint"));
        panel.setAttribute("aria-busy", "true");
        try {
          const detail = await api(sitePath(site.domain));
          if (openWebsiteRow !== entry) return;
          renderWebsiteVersion(version, detail.version);
          panel.replaceChildren(websiteQuickActions(detail, version));
        } catch (error) {
          if (openWebsiteRow !== entry) return;
          panel.replaceChildren(element("p", error.message, "feedback"));
          if (connectionErrorStatus(error)) {
            entry.retry = load;
            panel.append(action("Thử lại", load));
          }
        } finally {
          if (openWebsiteRow === entry) panel.removeAttribute("aria-busy");
        }
      };
      await load();
    });

    row.append(cell("Tên miền", trigger), cell("Trạng thái", element("span", status[0], "status " + status[1])),
      cell("Phiên bản", version), cell("Sao lưu VPS gần nhất", timestamp(site.vps_backup_at)),
      cell("Thao tác", action("Chi tiết", () => editSite(site.domain), "site-details")));
    return [row, extras];
  }

  function websiteQuickActions(site, version) {
    const quickForm = element("form", undefined, "quick-form");
    const { domain, allocation } = site;
    const sfu = field("Quay vòng SFU", "sfuRoundRobin", { type: "checkbox", checked: allocation.sfuRoundRobin });
    const recorder = field("Quay vòng máy ghi cục bộ", "recorderRoundRobin", { type: "checkbox", checked: allocation.recorderRoundRobin });
    const fields = element("fieldset", undefined, "quick-options");
    const sfuInput = sfu.querySelector("input");
    const recorderInput = recorder.querySelector("input");
    fields.append(element("legend", "Quay vòng thiết bị", "visually-hidden"), sfu, recorder);
    const save = element("button", "Lưu", "secondary");
    save.type = "submit";
    save.hidden = true;
    const operations = controls(save);
    const feedback = element("p", "", "feedback quick-feedback");
    feedback.setAttribute("role", "status");
    function report(message, ok) {
      feedback.textContent = message;
      feedback.dataset.ok = String(ok);
    }
    function refreshSave() {
      save.hidden = sfuInput.checked === allocation.sfuRoundRobin && recorderInput.checked === allocation.recorderRoundRobin;
    }
    fields.addEventListener("change", () => {
      report("");
      refreshSave();
    });
    quickForm.addEventListener("submit", async event => {
      event.preventDefault();
      const next = { sfuRoundRobin: sfuInput.checked, recorderRoundRobin: recorderInput.checked };
      const updated = await saveWebsiteRotation(site, next, fields, save, report);
      if (updated) {
        Object.assign(allocation, next);
        refreshSave();
        sfuInput.focus({ preventScroll: true });
      }
    });
    const { installed, release, requested, error } = site.version;
    if (site.connected && release && installed !== release.version && (!requested || ["failed", "release"].includes(error))) {
      const upgrade = action(requested ? "Thử nâng cấp lại" : "Nâng cấp", async () => {
        try {
          const result = await api(sitePath(domain) + "/update", "POST");
          renderWebsiteVersion(version, { installed: result.current ? result.version : installed, requested: !result.current });
          report(result.current ? "Website đã ở phiên bản mới nhất." : "VPS sẽ cập nhật khi không có buổi Live.", true);
          upgrade.hidden = true;
          sfuInput.focus({ preventScroll: true });
        } catch (error) {
          report(error.message, false);
        }
      }, "primary");
      operations.append(upgrade);
    }
    quickForm.append(fields, operations, feedback);
    return quickForm;
  }

  async function saveWebsiteRotation(site, allocation, fields, save, report) {
    fields.disabled = true;
    save.disabled = true;
    try {
      await api(sitePath(site.domain), "PUT", { revision: site.revision, allocation });
      site.revision += 1;
      report("Đã lưu quay vòng cho " + site.domain + ".", true);
      return true;
    } catch (error) {
      report(error.status === 409 ? "Cấu hình đã thay đổi. Đóng và mở lại dòng website trước khi lưu." : error.message, false);
      return false;
    } finally {
      fields.disabled = false;
      save.disabled = false;
    }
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
    const labels = { online: "Kết nối tốt", offline: "Không kết nối được", retry: "Chưa xác minh được",
      checking: "Đang kiểm tra…", failed: "Không kiểm tra được" };
    const tone = { online: "ok", offline: "off" };
    const entry = element("div");
    entry.append(element("span", labels[state] || "Chưa kiểm tra", "status " + (tone[state] || "warn")));
    if (checkedAt) entry.append(element("div", timestamp(checkedAt), "hint"));
    return entry;
  }

  function sfuCheckFailure({ reason, httpStatus }) {
    if (reason === "timeout") return "Cloudflare không phản hồi trong 8 giây.";
    if (reason === "network") return "Meet API chưa liên lạc được với Cloudflare.";
    if (reason === "invalid_response") return "Cloudflare chưa trả về mã phiên SFU hợp lệ.";
    if ([400, 401, 403, 404, 422].includes(httpStatus)) return "Cloudflare từ chối yêu cầu SFU (HTTP " + httpStatus + "). Kiểm tra App ID và App Secret.";
    if (httpStatus === 429) return "Cloudflare giới hạn số yêu cầu (HTTP 429).";
    return httpStatus ? "Cloudflare trả lỗi HTTP " + httpStatus + "." : "Chưa xác minh được kết nối SFU.";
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
      const status = element("div");
      status.setAttribute("role", "status");
      function showConnection(state, checkedAt, detail) {
        status.replaceChildren(connectionState(state, checkedAt));
        if (detail) status.append(element("div", detail, "hint"));
        if (sfu.enabled === 0) status.append(element("div", "Đã tắt nhận lớp", "hint"));
      }
      showConnection(sfu.state, sfu.checkedAt);
      const limit = sfu.monthlyLimitGB ?? 1000;
      const usage = sfu.usedBytes == null ? "—" : new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 }).format(sfu.usedBytes / 1e9);
      const operations = controls(action("Sửa / Gán website", () => editSFU(sfu)), action("Kiểm tra", async () => {
        showConnection("checking");
        try {
          const result = await api(path + "/check", "POST", {});
          if (result.state === "online") showConnection("online", result.checked_at);
          else showConnection("offline", result.checked_at, sfuCheckFailure(result));
        } catch (cause) {
          showConnection("failed", undefined, cause.message);
        }
      }));
      operations.append(action("Xóa", async () => {
        const target = sfu.domain ? " và gỡ khỏi " + sfu.domain : "";
        const note = sfu.domain ? " Nếu đây là SFU cuối cùng, website cần gán SFU khác để mở lớp Live mới." : "";
        if (!window.confirm("Xóa SFU " + sfu.name + " khỏi Meet API" + target + "?" + note)) return;
        await api(path, "DELETE");
        await showSFUs();
        say("main-feedback", "Đã xóa ứng dụng " + sfu.name + " khỏi Meet API.", true);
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
    const appIdField = field("App ID", "appId", { value: sfu.appId || "", required: true, pattern: "[A-Za-z0-9_\\-]{1,128}" });
    const secretField = field("App Secret", "appSecret", { type: "password", required: !sfu.appId, autocomplete: "off" });
    const appIdInput = appIdField.querySelector("input");
    const secretInput = secretField.querySelector("input");
    appIdInput.addEventListener("input", () => {
      secretInput.required = !sfu.appId || appIdInput.value.trim() !== sfu.appId;
    });
    openEditor(sfu.appId ? "Cloudflare SFU · " + sfu.name : "Thêm Cloudflare SFU", [
      grid(field("Tên hiển thị", "name", { value: sfu.name || "", required: true, maxLength: 100 }),
        appIdField, secretField, siteField), options,
      grid(field("Giới hạn lớp đồng thời", "maxRooms", { type: "number", min: 0, max: 10000, value: sfu.roomLimit ?? 0, required: true }),
        field("Hạn mức GB/tháng", "monthlyLimitGB", { type: "number", min: 1, max: 1000000, value: sfu.monthlyLimitGB ?? 1000, required: true }),
        field("Trọng số", "weight", { type: "number", min: 1, max: 100, value: sfu.weight ?? 1, required: true }),
        field("Nhận lớp mới", "enabled", { type: "checkbox", checked: sfu.enabled !== 0 })),
      element("p", "Khi đổi App ID, nhập App Secret của ứng dụng mới. Để gỡ SFU khỏi website, để trống ô Website được cấp.", "hint"),
      element("p", "Giới hạn lớp bằng 0 là không giới hạn. Dừng phân lớp mới ở 85% hạn mức lưu lượng ước tính.", "hint"),
    ], { label: "Lưu ứng dụng", async run(data) {
      const appId = data.get("appId").trim();
      await api("/v1/admin/sfus/" + encodeURIComponent(sfu.appId || appId), "PUT", {
        appId, name: data.get("name"), domain: data.get("domain").trim().toLowerCase(), appSecret: data.get("appSecret"),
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
    const site = await api(sitePath(domain));
    const recording = site.recording;
    const advanced = element("details");
    const modes = [["none", "Không cho ghi hình"], ["browser", "Trình duyệt"], ["cluster", "Máy ghi cục bộ"]];
    const legacy = recording.mode === "cloudflare";
    if (legacy) modes.unshift(["", "Đang dùng cấu hình ghi cũ"]);
    advanced.append(element("summary", "Ghi hình và kho video"),
      grid(choice("Chế độ ghi", "mode", modes, legacy ? "" : recording.mode),
        field("Ngày giữ video", "retentionDays", { type: "number", min: "1", max: "3650", value: String(recording.retentionDays) }),
        field("R2 Account ID", "r2Account", { value: recording.storage?.account || "" }),
        field("R2 Bucket", "r2Bucket", { value: recording.storage?.bucket || "" }),
        field("R2 Access Key", "r2Access", { type: "password", autocomplete: "off" }),
        field("R2 Secret Key", "r2Secret", { type: "password", autocomplete: "off" })),
      element("p", "Ghép máy Windows/Ubuntu trong Cài đặt → Máy ghi cục bộ. Để trống ô khóa để giữ khóa đã lưu.", "hint"));
    if (legacy) advanced.append(element("p", "Chọn Máy ghi cục bộ để áp dụng cho các buổi mới.", "hint"));
    const allocation = element("details");
    allocation.open = true;
    allocation.append(element("summary", "Quay vòng thiết bị"),
      grid(field("Quay vòng SFU", "sfuRoundRobin", { type: "checkbox", checked: site.allocation.sfuRoundRobin }),
        field("Quay vòng máy ghi cục bộ", "recorderRoundRobin", { type: "checkbox", checked: site.allocation.recorderRoundRobin })),
      element("p", "Buổi mới lần lượt dùng thiết bị đủ điều kiện. Thiết bị đang phục vụ giữ buổi đã nhận.", "hint"));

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

    const nodes = [dateFields(site), connection, versions, allocation, advanced,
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
        allocation: { sfuRoundRobin: data.has("sfuRoundRobin"), recorderRoundRobin: data.has("recorderRoundRobin") },
      };
      if (data.get("mode")) {
        payload.recording = { mode: data.get("mode"), retentionDays: Number(data.get("retentionDays")) || 30 };
        if (data.get("r2Bucket")) payload.recording.storage = { account: data.get("r2Account"), bucket: data.get("r2Bucket"),
          access: data.get("r2Access"), secret: data.get("r2Secret") };
      }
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

  async function showRecorders(append = false) {
    const base = "/v1/admin/native-recorders";
    const params = new URLSearchParams({ q: state.recorderSearch,
      ...(append && state.recorderNext ? { after: state.recorderNext } : {}) });
    const { nodes, next } = await api(base + "?" + params);
    const list = byId("recorder-list");
    if (!append) list.replaceChildren();
    state.recorderNext = next;
    for (const node of nodes) {
      const now = Date.now() / 1000;
      const online = !!node.lastSeen && now - node.lastSeen <= 90;
      const statusView = !node.enabled ? ["Tạm dừng", "off"] : online ? ["Đã kết nối", "ok"] :
        node.lastSeen ? ["Mất kết nối", "off"] : now >= node.expiresAt ? ["Hết hạn mã ghép", "off"] : ["Chờ ghép máy", "warn"];
      const status = element("div");
      status.append(element("span", statusView[0], "status " + statusView[1]));
      if (node.lastSeen) status.append(element("div", timestamp(node.lastSeen), "hint"));
      const name = element("div", node.name);
      if (node.platform) name.append(element("div", (node.platform === "win32" ? "Windows" : "Ubuntu/Linux") + " · " + node.version, "hint"));
      const resource = base + "/" + node.id;
      const row = element("tr");
      row.append(cell("Máy ghi", name), cell("Website", node.domain), cell("Kết nối", status),
        cell("Lớp ghi", online ? (node.busy ? "1 / 1" : "0 / 1") : "—"), cell("Thao tác", controls(
          action(node.enabled ? "Tạm dừng" : "Bật lại", async () => {
            await api(resource, "PUT", { enabled: !node.enabled });
            await showRecorders();
            say("main-feedback", node.enabled ? "Đã tạm dừng nhận buổi mới." : "Đã bật nhận buổi mới.", true);
          }),
          action("Xóa", async () => {
            if (!window.confirm("Xóa máy ghi " + node.name + " khỏi " + node.domain + "? Máy sẽ dừng nhận buổi mới.")) return;
            await api(resource, "DELETE");
            await showRecorders();
            say("main-feedback", "Đã xóa máy ghi cục bộ.", true);
          }))));
      list.append(row);
    }
    if (!list.children.length) list.append(emptyRow(5, "Chưa có máy ghi cục bộ phù hợp."));
    byId("more-recorders").hidden = !next;
  }

  function recorderGuide(node) {
    const release = "https://github.com/lehuunghi/meet-server/releases/download/recorder-agent-v0.7.3/";
    const asset = (name, filename) => {
      const link = element("a", name, "button");
      link.href = release + filename;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    };
    const windows = "meet-recorder-windows-x64-setup.exe";
    const ubuntu = "meet-recorder-linux-x64.tar.gz";
    const command = element("pre");
    command.append(element("code", "sha256sum -c " + ubuntu + ".sha256\n" +
      "tar -xzf " + ubuntu + "\nsudo bash meet-recorder-linux-x64/install-linux.sh"));
    const details = [
      element("p", "Tải gói phù hợp bằng tài khoản GitHub có quyền vào kho Meet Server.", "hint"),
      element("h3", "Windows x64"),
      controls(asset("Tải bộ cài Windows", windows), asset("Tải SHA-256", windows + ".sha256")),
      element("p", "Đối chiếu SHA-256, chạy bộ cài với quyền quản trị rồi nhập địa chỉ website và mã ghép.", "hint"),
      element("h3", "Ubuntu x64"),
      controls(asset("Tải gói Ubuntu", ubuntu), asset("Tải SHA-256", ubuntu + ".sha256")),
      element("p", "Mở terminal tại thư mục chứa hai tệp, chạy các lệnh dưới đây và nhập thông tin khi được hỏi.", "hint"),
      command,
    ];
    if (node) {
      details.unshift(
        field("Địa chỉ website", "recorderOrigin", { readOnly: true, value: "https://" + node.domain }),
        field("Mã ghép máy", "recorderCode", { readOnly: true, value: node.code, autocomplete: "off" }),
        controls(action("Sao chép mã", async () => {
          await navigator.clipboard.writeText(node.code);
          say("dialog-feedback", "Đã sao chép mã ghép.", true);
        })),
        element("p", "Mã dùng một lần đến " + timestamp(node.expiresAt) +
          ". Nếu website chưa nhận mã, đợi lần đồng bộ kế tiếp rồi nhập lại.", "hint"));
    }
    openEditor(node ? "Ghép máy · " + node.name : "Cài đặt máy ghi cục bộ", details);
  }

  async function recorderEditor() {
    const { sites } = await api("/v1/admin/sites");
    const options = element("datalist");
    options.id = "native-recorder-sites";
    for (const site of sites.filter(entry => entry.connected)) {
      const option = element("option");
      option.value = site.domain;
      options.append(option);
    }
    const domain = field("Website", "domain", { required: true, autocomplete: "off", placeholder: "truong.example.org" });
    domain.querySelector("input").setAttribute("list", options.id);
    openEditor("Thêm máy ghi cục bộ", [
      grid(field("Tên máy ghi", "name", { required: true, maxLength: 100 }), domain),
      options,
      element("p", "Mỗi lần ghép kết nối một dịch vụ ghi với một website. Bạn có thể ghép nhiều máy cho cùng website.", "hint"),
    ], { label: "Tạo mã ghép", async run(data) {
      const node = await api("/v1/admin/native-recorders", "POST", {
        name: data.get("name"), domain: data.get("domain").trim().toLowerCase(),
      });
      recorderGuide(node);
      await showRecorders();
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

  let tabRequest = 0;
  let tabNeedsRetry = false;

  async function loadTab(tab) {
    const request = ++tabRequest;
    byId("retry-tab").disabled = true;
    try {
      if (tab === "accounts") await showAccounts();
      else if (tab === "backups") await showBackupSites();
      else if (tab === "settings") {
        if (state.user.role === "admin") await Promise.all([showRecorders(), showSFUs()]);
      }
      else await showSites();
      if (request === tabRequest) {
        tabNeedsRetry = false;
        byId("tab-connection").hidden = true;
      }
    } catch (error) {
      let failure = error;
      if (error.status === 403) {
        try { await api("/v1/admin/session/me"); }
        catch (sessionError) { failure = sessionError; }
      }
      if (request !== tabRequest) return;
      if (failure.status === 401) {
        state.user = null;
        document.body.classList.remove("dashboard-ready");
        byId("header-actions").hidden = true;
        byId("nav").hidden = true;
        byId(tab).hidden = true;
        byId("tab-connection").hidden = true;
        tabNeedsRetry = false;
        byId("sign-in").hidden = false;
        say("login-feedback", "Phiên đã hết hạn. Vui lòng đăng nhập lại.");
      } else if (connectionErrorStatus(failure)) {
        tabNeedsRetry = true;
        byId("tab-connection").hidden = false;
        say("tab-connection-feedback", connectionMessage);
      } else {
        tabNeedsRetry = false;
        byId("tab-connection").hidden = true;
        say("main-feedback", failure.message);
      }
    } finally {
      if (request === tabRequest) byId("retry-tab").disabled = false;
    }
  }

  async function showTab(tab) {
    state.tab = tab;
    byId("header-actions").open = false;
    for (const section of ["websites", "backups", "accounts", "settings"]) {
      byId(section).hidden = section !== tab;
      byId(section + "-tab").setAttribute("aria-current", section === tab ? "page" : "false");
    }
    say("main-feedback");
    byId("tab-connection").hidden = true;
    tabNeedsRetry = false;
    await loadTab(tab);
  }

  async function signedIn(user) {
    state.user = user;
    document.body.classList.toggle("dashboard-ready", !user.mustChange);
    byId("session-check").hidden = true;
    byId("first-setup").hidden = true;
    byId("sign-in").hidden = true;
    byId("header-actions").hidden = false;
    byId("nav").hidden = user.mustChange;
    byId("accounts-tab").hidden = user.role !== "admin";
    byId("publish-release").hidden = user.role !== "admin";
    byId("native-recorder-settings").hidden = user.role !== "admin";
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
  bind("password-button", () => {
    byId("header-actions").open = false;
    password();
  });
  bind("logout", async () => { await api("/v1/admin/session/logout", "POST"); location.reload(); });
  bind("new-site", addSite);
  bind("publish-release", publishRelease);
  bind("new-account", () => accountEditor());
  bind("new-recorder", recorderEditor);
  bind("recorder-guide", recorderGuide);
  bind("more-recorders", () => showRecorders(true));
  bind("new-sfu", () => editSFU());
  bind("more-sfus", () => showSFUs(true));
  bind("more-backups", () => showBackupSites(true));
  bind("backups-tab", () => showTab("backups"));
  bind("websites-tab", () => showTab("websites"));
  bind("accounts-tab", () => showTab("accounts"));
  bind("settings-tab", () => showTab("settings"));
  bind("more-sites", () => showSites(true));
  bind("restore-button", restore);
  for (const [id, key, refresh] of [["sfu-search", "sfuSearch", showSFUs], ["backup-search", "backupSearch", showBackupSites],
    ["recorder-search", "recorderSearch", showRecorders]]) {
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
  let checkingSession = false;
  let sessionNeedsRetry = false;
  async function checkSession() {
    if (checkingSession || state.user) return;
    checkingSession = true;
    const retry = byId("retry-session");
    retry.disabled = true;
    try {
      const user = await api("/v1/admin/session/me").catch(error => {
        if (error.status === 401) return null;
        throw error;
      });
      if (user) {
        sessionNeedsRetry = false;
        await signedIn(user);
      } else {
        const { available } = await api("/v1/admin/setup");
        sessionNeedsRetry = false;
        byId("session-check").hidden = true;
        byId("first-setup").hidden = !available;
        byId("sign-in").hidden = available;
      }
    } catch (error) {
      sessionNeedsRetry = true;
      retry.hidden = false;
      say("session-feedback", connectionErrorStatus(error) ? connectionMessage : error.message);
    } finally {
      checkingSession = false;
      retry.disabled = false;
    }
  }
  const restoreConnection = () => {
    if (!navigator.onLine) return;
    if (sessionNeedsRetry) void checkSession();
    if (tabNeedsRetry && !editor.open && !byId("retry-tab").disabled) void loadTab(state.tab);
    else if (state.user && state.tab === "websites" && !editor.open) void openWebsiteRow?.retry?.();
  };
  bind("retry-session", checkSession);
  bind("retry-tab", () => loadTab(state.tab));
  window.addEventListener("online", restoreConnection);
  window.addEventListener("pageshow", restoreConnection);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") restoreConnection();
  });
  void checkSession().then(() => { if (sessionNeedsRetry || tabNeedsRetry) setTimeout(restoreConnection, 2500); });
})();
`;
