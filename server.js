/* ============================================================
   Локальный HTTP-сервер для разработки.
   На Vercel используется serverless-функция api/index.js.
   ============================================================ */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const db = require("./database");
const { handleApiRequest } = require("./app");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = __dirname;
const STATIC_FILES = new Set([
  "index.html",
  "transactions.html",
  "analytics.html",
  "login.html",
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname.startsWith("/api/")) {
    await handleApiRequest(req, res, url);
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
