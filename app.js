/* ============================================================
   Общая обработка API-запросов.
   Используется и локальным сервером (server.js), и Vercel Function (api/index.js).
   ============================================================ */
"use strict";

const db = require("./database");

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store"
  });
  res.end(payload);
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

async function handleApi(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;

  if (pathname === "/api/transactions" && method === "GET") {
    const filters = parseFilters(url.searchParams);
    const [transactions, stats] = await Promise.all([
      db.listTransactions(filters),
      db.getStats(filters)
    ]);
    sendJson(res, 200, { transactions, stats });
    return;
  }

  if (pathname === "/api/transactions" && method === "POST") {
    const body = await readBody(req);
    sendJson(res, 201, { transaction: await db.createTransaction(body) });
    return;
  }

  if (pathname === "/api/analytics" && method === "GET") {
    const filters = parseFilters(url.searchParams);
    const [analytics, allTransactions] = await Promise.all([
      db.getAnalytics(filters),
      db.listTransactions()
    ]);
    sendJson(res, 200, { ...analytics, allTransactions });
    return;
  }

  if (pathname.startsWith("/api/transactions/") && method === "DELETE") {
    const id = pathname.slice("/api/transactions/".length);
    const deleted = await db.deleteTransaction(id);
    if (!deleted) {
      sendJson(res, 404, { error: "Операция не найдена" });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/transactions" && method === "DELETE") {
    const deleted = await db.clearTransactions();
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
    const status = error instanceof db.ValidationError ? error.status : 500;
    if (status === 500) console.error(error);
    if (!res.headersSent) {
      sendJson(res, status, { error: error.message || "Внутренняя ошибка сервера" });
    }
  }
}

module.exports = { handleApiRequest, sendJson };
