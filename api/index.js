/* ============================================================
   Vercel Function: обработка всех /api/* маршрутов.
   Статические страницы Vercel отдаёт напрямую из корня проекта.
   ============================================================ */
"use strict";

const { handleApiRequest } = require("../app");

async function handler(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  await handleApiRequest(req, res, url);
}

module.exports = handler;
module.exports.default = handler;
