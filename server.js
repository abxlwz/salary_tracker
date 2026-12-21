/* ============================================================
   HTTP-сервер для финансового трекера (Node.js, без зависимостей)
   ============================================================ */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const db = require("./database");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = __dirname;
const STATIC_FILES = new Set([
  "index.html",
  "transactions.html",
  "analytics.html",
  "style.css",
  "script.js"
]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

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

function serveStatic(req, res, pathname) {
  let relative = decodeURIComponent(pathname);
  if (relative === "/" || relative === "") relative = "/index.html";

  // Отдаём только файлы фронтенда: исходники сервера и база не публикуются
  const name = relative.replace(/^\/+/, "");
  if (!STATIC_FILES.has(name)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const filePath = path.join(PUBLIC_DIR, name);

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    fs.createReadStream(filePath).pipe(res);
  });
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname.startsWith("/api/")) {
    try {
      await handleApi(req, res, url);
    } catch (error) {
      const status = error instanceof db.ValidationError ? error.status : 500;
      if (status === 500) console.error(error);
      sendJson(res, status, { error: error.message || "Внутренняя ошибка сервера" });
    }
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    res.end("Method not allowed");
    return;
  }

  serveStatic(req, res, url.pathname);
});

db.ready.then(() => {
  server.listen(PORT, HOST, () => {
    console.log(`Финансовый трекер: http://localhost:${PORT}`);
    console.log(`Режим базы данных: ${db.MODE === "turso" ? "Turso (libSQL)" : "локальный SQLite"}`);
    console.log(`Цель: ${db.DB_TARGET}`);
  });
}).catch((error) => {
  console.error("Не удалось подготовить базу данных:", error);
  process.exit(1);
});

async function shutdown() {
  server.close(async () => {
    try {
      await db.close();
    } catch (error) {
      console.error("Ошибка при закрытии базы данных:", error);
    }
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
