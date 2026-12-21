/* ============================================================
   Применение схемы базы данных (локальный SQLite или Turso)
   ============================================================ */
"use strict";

const db = require("../database");

(async () => {
  await db.ready;
  const mode = db.MODE === "turso" ? "Turso (libSQL)" : "локальный SQLite";
  console.log(`Схема готова: ${mode} — ${db.DB_TARGET}`);
  await db.close();
})().catch((error) => {
  console.error("Не удалось применить схему базы данных:", error);
  process.exit(1);
});
