/* ============================================================
   Общая обработка API-запросов.
   Используется и локальным сервером (server.js), и Vercel Function (api/index.js).
   Все данные доступны только авторизованному пользователю.
   ============================================================ */
"use strict";

const db = require("./database");

const SESSION_COOKIE = "finance_session";
const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // 30 дней

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(payload);
}

function isSecureRequest(req) {
  const forwarded = String(req.headers["x-forwarded-proto"] || "");
  return forwarded.split(",")[0].trim() === "https";
}

function sessionCookie(token, req) {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}${secure}`;
}

function emptyCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function getSessionToken(req) {
  const cookies = String(req.headers.cookie || "");
  for (const item of cookies.split(";")) {
    const [name, ...rest] = item.trim().split("=");
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join("="));
  }

  // Дополнительно поддерживаем Bearer-токен (удобно для скриптов и мобильных клиентов)
  const authorization = String(req.headers.authorization || "");
  if (authorization.startsWith("Bearer ")) return authorization.slice(7).trim();
  return "";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(new db.ValidationError("Слишком большой запрос"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed = text ? JSON.parse(text) : {};
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Ожидается JSON-объект");
        }
        resolve(parsed);
      } catch (error) {
        reject(new db.ValidationError("Некорректный JSON: " + error.message));
      }
    });

    req.on("error", reject);
  });
}

function parseFilters(searchParams) {
  const numeric = (name) => {
    const raw = searchParams.get(name);
    if (raw === null || raw === "") return undefined;
    const value = Number(raw.replace(",", "."));
    return Number.isFinite(value) ? value : undefined;
  };

  return {
    type: searchParams.get("type") || "",
    category: searchParams.get("category") || "",
    dateFrom: searchParams.get("dateFrom") || "",
    dateTo: searchParams.get("dateTo") || "",
    search: (searchParams.get("search") || "").trim(),
    minAmount: numeric("minAmount"),
    maxAmount: numeric("maxAmount"),
    sort: searchParams.get("sort") || "date-desc"
  };
}

// ---------- Авторизация ----------
async function handleAuth(req, res, url, method) {
  const pathname = url.pathname;

  if (pathname === "/api/auth/me" && method === "GET") {
    const user = await db.getSessionUser(getSessionToken(req));
    sendJson(res, 200, { user });
    return true;
  }

  if (pathname === "/api/auth/register" && method === "POST") {
    const body = await readBody(req);
    const user = await db.createUser(body.email, body.password);
    const token = await db.createSession(user.id);
    sendJson(res, 201, { user }, { "Set-Cookie": sessionCookie(token, req) });
    return true;
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    const body = await readBody(req);
    const user = await db.verifyUserCredentials(body.email, body.password);
    if (!user) {
      sendJson(res, 401, { error: "Неверный email или пароль" });
      return true;
    }
    const token = await db.createSession(user.id);
    sendJson(res, 200, { user }, { "Set-Cookie": sessionCookie(token, req) });
    return true;
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    await db.deleteSession(getSessionToken(req));
    sendJson(res, 200, { ok: true }, { "Set-Cookie": emptyCookie() });
    return true;
  }

  return false;
}

async function handleApi(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;

  if (pathname.startsWith("/api/auth/")) {
    const handled = await handleAuth(req, res, url, method);
    if (handled) return;
  }

  // Все остальные маршруты требуют действующей сессии
  const user = await db.getSessionUser(getSessionToken(req));
  if (!user) throw new db.UnauthorizedError();
  const userId = user.id;

  if (pathname === "/api/transactions" && method === "GET") {
    const filters = parseFilters(url.searchParams);
    const [transactions, stats] = await Promise.all([
      db.listTransactions(userId, filters),
      db.getStats(userId, filters)
    ]);
    sendJson(res, 200, { transactions, stats, user });
    return;
  }

  if (pathname === "/api/transactions" && method === "POST") {
    const body = await readBody(req);
    const transaction = await db.createTransaction(userId, body);
    sendJson(res, 201, { transaction });
    return;
  }

  if (pathname === "/api/analytics" && method === "GET") {
    const filters = parseFilters(url.searchParams);
    const [analytics, allTransactions] = await Promise.all([
      db.getAnalytics(userId, filters),
      db.listTransactions(userId)
    ]);
    sendJson(res, 200, { ...analytics, allTransactions });
    return;
  }

  if (pathname.startsWith("/api/transactions/") && method === "DELETE") {
    const id = pathname.slice("/api/transactions/".length);
    const deleted = await db.deleteTransaction(userId, id);
    if (!deleted) {
      sendJson(res, 404, { error: "Операция не найдена" });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/transactions" && method === "DELETE") {
    const deleted = await db.clearTransactions(userId);
    sendJson(res, 200, { ok: true, deleted });
    return;
  }

  sendJson(res, 404, { error: "Маршрут не найден" });
}

// Единая точка входа: и для http.createServer, и для serverless
async function handleApiRequest(req, res, url) {
  try {
    await handleApi(req, res, url);
  } catch (error) {
    const status = error instanceof db.ValidationError || error instanceof db.UnauthorizedError
      ? error.status
      : 500;
    if (status === 500) console.error(error);
    if (!res.headersSent) {
      sendJson(res, status, { error: error.message || "Внутренняя ошибка сервера" });
    }
  }
}

module.exports = { handleApiRequest, sendJson };
