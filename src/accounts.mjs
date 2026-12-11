import { bearer, error, json, jsonBody, sameOrigin } from "./http.mjs";
import { credentialPattern, equal, hash, installationSecret } from "./security.mjs";

const cookieName = "__Host-meet-session";
const sessionTime = 12 * 60 * 60;
const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const now = () => Math.floor(Date.now() / 1000);
const usernameOf = name => typeof name === "string" && /^[a-z0-9][a-z0-9_.-]{2,63}$/.test(name) ? name : "";
const validPassword = value => typeof value === "string" && value.length >= 12 && value.length <= 256;
const viewUser = user => ({ username: user.username, role: user.role, enabled: !!user.enabled,
  mustChange: !!user.must_change, registeredAt: user.created_at, lastLoginAt: user.last_login });
const sessionCookie = (token, age) => `${cookieName}=${token}; Max-Age=${age}; Path=/; Secure; HttpOnly; SameSite=Strict`;

async function passwordHash(password, env, salt = randomToken()) {
  const pepper = await installationSecret(env, "AUTH_PEPPER");
  if (!credentialPattern.test(pepper)) throw new Error("Invalid AUTH_PEPPER");
  const key = await crypto.subtle.importKey("raw", encoder.encode(pepper),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const prehash = await crypto.subtle.sign("HMAC", key, encoder.encode("meet-admin-password:" + password));
  const material = await crypto.subtle.importKey("raw", prehash, "PBKDF2", false, ["deriveBits"]);
  const result = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256",
    salt: encoder.encode(salt), iterations: 100000 }, material, 256);
  return salt + ":" + hex(new Uint8Array(result));
}

function tokenCookie(request) {
  const part = (request.headers.get("Cookie") ?? "").split(";").map(value => value.trim()).find(value => value.startsWith(cookieName + "="));
  const token = part?.slice(cookieName.length + 1) ?? "";
  return credentialPattern.test(token) ? token : "";
}

export async function adminIdentity(request, env, { allowToken = true, allowPasswordChange = false } = {}) {
  const token = bearer(request);
  if (allowToken && credentialPattern.test(env.ADMIN_TOKEN ?? "") && equal(token, env.ADMIN_TOKEN)) {
    return { role: "admin", service: true };
  }
  const session = tokenCookie(request);
  if (!session || (!["GET", "HEAD"].includes(request.method) && !sameOrigin(request))) return null;
  const user = await env.DB.prepare(`SELECT admin_users.* FROM admin_sessions
    JOIN admin_users ON admin_users.username = admin_sessions.username
    WHERE admin_sessions.hash = ? AND admin_sessions.expires_at > ? AND admin_users.enabled = 1
      AND admin_sessions.revision = admin_users.auth_revision`)
    .bind(await hash(session), now()).first();
  return user && (!user.must_change || allowPasswordChange) ? user : null;
}

async function createSession(env, username, revision) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO admin_sessions (hash, username, revision, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hash(token), username, revision, now() + sessionTime).run();
  return sessionCookie(token, sessionTime);
}

async function consumeAttempt(env, subject, timestamp) {
  const entry = await env.DB.prepare(`INSERT INTO login_windows (subject, attempts, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(subject) DO UPDATE SET attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING attempts`).bind(subject, timestamp + 600, timestamp, timestamp).first();
  return entry.attempts;
}

async function login(request, env) {
  if (!sameOrigin(request)) return error(403, "Yêu cầu đăng nhập phải đến từ trang quản trị.");
  const fields = await jsonBody(request, 2048);
  const username = usernameOf(fields.username);
  if (!username || !validPassword(fields.password)) return error(401, "Tên đăng nhập hoặc mật khẩu chưa đúng.");
  const timestamp = now();
  const addr = request.headers.get("CF-Connecting-IP") ?? "local";
  const byIP = await hash("ip:" + addr);
  if (await consumeAttempt(env, byIP, timestamp) > 40) return error(429, "Hãy thử lại sau 10 phút.");
  const byAccount = await hash("account:" + username);
  if (await consumeAttempt(env, byAccount, timestamp) > 8) return error(429, "Hãy thử lại sau 10 phút.");
  const user = await env.DB.prepare("SELECT * FROM admin_users WHERE username = ?").bind(username).first();
  const candidate = await passwordHash(fields.password, env, user?.password.split(":")[0] ?? "0".repeat(64));
  if (!user?.enabled || !equal(candidate, user.password)) return error(401, "Tên đăng nhập hoặc mật khẩu chưa đúng.");
  const changed = await env.DB.prepare("UPDATE admin_users SET last_login = ? WHERE username = ? AND enabled = 1 AND password = ?")
    .bind(timestamp, username, user.password).run();
  if (!changed.meta.changes) return error(401, "Hãy đăng nhập lại.");
  const session = await createSession(env, username, user.auth_revision);
  await env.DB.prepare("DELETE FROM login_windows WHERE subject = ?").bind(byAccount).run();
  user.last_login = timestamp;
  return json(viewUser(user), 200, { "Set-Cookie": session });
}

async function firstAdmin(request, env) {
  const key = env.MEET_SETUP_KEY ?? "";
  const available = credentialPattern.test(key) &&
    !await env.DB.prepare("SELECT username FROM admin_users WHERE role = 'admin' LIMIT 1").first();
  if (request.method === "GET") return json({ available });
  if (request.method !== "POST") return error(405, "Phương thức không hỗ trợ.");
  if (!sameOrigin(request)) return error(403, "Mở trang quản trị để khởi tạo.");
  if (!available) return error(409, "Trang khởi tạo đã đóng.");
  const input = await jsonBody(request, 2048);
  if (!equal(input.key, key)) return error(403, "Mã khởi tạo chưa đúng.");
  const username = usernameOf(input.username);
  if (!username || !validPassword(input.password)) return error(400, "Tên đăng nhập hoặc mật khẩu chưa hợp lệ.");
  const result = await env.DB.prepare(`INSERT INTO admin_users (username, password, role, created_at)
    SELECT ?, ?, 'admin', ? WHERE NOT EXISTS (SELECT 1 FROM admin_users WHERE role = 'admin')
    ON CONFLICT(username) DO NOTHING`).bind(username, await passwordHash(input.password, env), now()).run();
  if (!result.meta.changes) return error(409, "Trang khởi tạo đã đóng hoặc tên đăng nhập đã được dùng.");
  return json({ username }, 201);
}

export async function accounts(request, env, path) {
  if (path === "/v1/admin/setup") return firstAdmin(request, env);
  if (path === "/v1/admin/session/login" && request.method === "POST") return login(request, env);
  const person = await adminIdentity(request, env, {
    allowToken: path.startsWith("/v1/admin/accounts"),
    allowPasswordChange: path.startsWith("/v1/admin/session/"),
  });
  if (!person) return error(401, "Cần đăng nhập quản trị.");
  if (path === "/v1/admin/session/me" && request.method === "GET") return json(viewUser(person));
  if (path === "/v1/admin/session/logout" && request.method === "POST") {
    await env.DB.prepare("DELETE FROM admin_sessions WHERE hash = ?").bind(await hash(tokenCookie(request))).run();
    return json({}, 200, { "Set-Cookie": sessionCookie("", 0) });
  }
  if (path === "/v1/admin/session/password" && request.method === "POST") {
    const input = await jsonBody(request, 2048);
    if (!validPassword(input.password) || !validPassword(input.current) || input.password === input.current) {
      return error(400, "Chọn mật khẩu mới khác mật khẩu hiện tại và có ít nhất 12 ký tự.");
    }
    if (!equal(await passwordHash(input.current, env, person.password.split(":")[0]), person.password)) {
      return error(403, "Mật khẩu hiện tại chưa đúng.");
    }
    const result = await env.DB.prepare("UPDATE admin_users SET password = ?, must_change = 0, auth_revision = auth_revision + 1 WHERE username = ? AND auth_revision = ?")
      .bind(await passwordHash(input.password, env), person.username, person.auth_revision).run();
    if (!result.meta.changes) return error(409, "Tài khoản vừa thay đổi. Hãy đăng nhập lại.");
    await env.DB.prepare("DELETE FROM admin_sessions WHERE username = ?").bind(person.username).run();
    return json({}, 200, { "Set-Cookie": await createSession(env, person.username, person.auth_revision + 1) });
  }
  if (person.role !== "admin") return error(403, "Chỉ quản trị viên được quản lý tài khoản.");
  if (path === "/v1/admin/accounts") {
    if (request.method === "GET") {
      const data = await env.DB.prepare("SELECT * FROM admin_users ORDER BY username LIMIT 500").all();
      return json({ accounts: data.results.map(viewUser) });
    }
    if (request.method !== "POST") return error(405, "Phương thức không hỗ trợ.");
    const input = await jsonBody(request);
    const username = usernameOf(input.username);
    if (!username || !validPassword(input.password) || !["admin", "operator"].includes(input.role)) {
      return error(400, "Tên đăng nhập, vai trò hoặc mật khẩu chưa hợp lệ.");
    }
    const result = await env.DB.prepare(`INSERT INTO admin_users (username, password, role, must_change, created_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING`).bind(username, await passwordHash(input.password, env),
        input.role, person.service && input.mustChange === false ? 0 : 1, now()).run();
    if (!result.meta.changes) return error(409, "Tên đăng nhập đã tồn tại.");
    return json({ username }, 201);
  }
  const match = /^\/v1\/admin\/accounts\/([a-z0-9_.-]{3,64})$/.exec(path);
  if (!match || request.method !== "PATCH") return error(404, "Không tìm thấy chức năng.");
  const input = await jsonBody(request);
  const target = match[1];
  if (target === person.username) return error(400, "Dùng mục Đổi mật khẩu để thay đổi tài khoản của bạn.");
  if (typeof input.enabled === "boolean") {
    const result = await env.DB.prepare(`UPDATE admin_users SET enabled = ?, auth_revision = auth_revision + 1 WHERE username = ?
      AND (? = 1 OR role <> 'admin' OR enabled = 0 OR
      (SELECT COUNT(*) FROM admin_users WHERE role = 'admin' AND enabled = 1) > 1)`)
      .bind(Number(input.enabled), target, Number(input.enabled)).run();
    if (!result.meta.changes) return error(409, "Tài khoản không tồn tại hoặc là quản trị viên cuối cùng.");
  } else if (validPassword(input.password)) {
    const result = await env.DB.prepare("UPDATE admin_users SET password = ?, must_change = 1, auth_revision = auth_revision + 1 WHERE username = ?")
      .bind(await passwordHash(input.password, env), target).run();
    if (!result.meta.changes) return error(404, "Không tìm thấy tài khoản.");
  } else return error(400, "Chọn trạng thái hoặc mật khẩu mới từ 12 ký tự.");
  await env.DB.prepare("DELETE FROM admin_sessions WHERE username = ?").bind(target).run();
  return json({});
}

export async function sweepAccounts(env) {
  const time = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?").bind(time),
    env.DB.prepare("DELETE FROM login_windows WHERE expires_at <= ?").bind(time),
  ]);
}
