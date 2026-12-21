/* ============================================================
   Слой базы данных: локальный SQLite или удалённый Turso (libSQL).

   Локальный режим используется по умолчанию.
   Если задан TURSO_DATABASE_URL (или LIBSQL_URL), подключаемся к Turso.
   ============================================================ */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Подгружаем .env до чтения переменных окружения
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envPath);
}

const { createClient } = require("@libsql/client");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, "finance.db");
const TURSO_URL = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL || "";
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN || "";

const MODE = TURSO_URL ? "turso" : "local";
const DB_TARGET = TURSO_URL || DB_PATH;
const SCHEMA_SQL = fs.readFileSync(
  path.join(__dirname, "migrations", "001_create_transactions.sql"),
  "utf8"
);

// ---------- Адаптеры: единый асинхронный API для SQLite и libSQL ----------
function createLocalAdapter() {
  // node:sqlite требуется только для локального режима (Node.js >= 22.5)
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const native = new DatabaseSync(DB_PATH);
  native.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

  return {
    mode: "local",
    exec: async (sql) => native.exec(sql),
    prepare: (sql) => {
      const statement = native.prepare(sql);
      return {
        all: async (...args) => statement.all(...args).map((row) => ({ ...row })),
        get: async (...args) => {
          const row = statement.get(...args);
          return row ? { ...row } : undefined;
        },
        run: async (...args) => {
          const info = statement.run(...args);
          return {
            changes: Number(info.changes) || 0,
            lastInsertRowid: info.lastInsertRowid
          };
        }
      };
    },
    close: async () => native.close()
  };
}

function createTursoAdapter() {
  const client = createClient({
    url: TURSO_URL,
    ...(TURSO_TOKEN ? { authToken: TURSO_TOKEN } : {})
  });

  const execute = (sql, args = []) => client.execute({ sql, args });

  return {
    mode: "turso",
    exec: async (sql) => client.executeMultiple(sql),
    prepare: (sql) => ({
      all: async (...args) => (await execute(sql, args)).rows.map((row) => ({ ...row })),
      get: async (...args) => {
        const row = (await execute(sql, args)).rows[0];
        return row ? { ...row } : undefined;
      },
      run: async (...args) => {
        const result = await execute(sql, args);
        return { changes: Number(result.rowsAffected) || 0 };
      }
    }),
    close: async () => client.close()
  };
}

const db = MODE === "turso" ? createTursoAdapter() : createLocalAdapter();

// Схема применяется и локально, и в Turso; CREATE IF NOT EXISTS делает это безопасным.
// Небольшой ретрай помогает при одновременном старте нескольких serverless-инстансов.
const ready = (async () => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await db.exec(SCHEMA_SQL);
      return;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
})();

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.status = 400;
  }
}

const ALLOWED_TYPES = new Set(["income", "expense"]);
const SORT_MAP = {
  "date-desc": "date DESC, id DESC",
  "date-asc": "date ASC, id ASC",
  "amount-desc": "amount DESC, date DESC",
  "amount-asc": "amount ASC, date DESC"
};

async function generateId() {
  let id = Date.now();
  // Защита от коллизий при добавлении в одну миллисекунду
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const existing = await db.prepare("SELECT 1 FROM transactions WHERE id = ?").get(id);
    if (!existing) return id;
    id += 1;
  }
  throw new Error("Не удалось сгенерировать уникальный id операции");
}

// Проверка и нормализация одной операции
async function normalizeTransaction(input) {
  if (!input || typeof input !== "object") {
    throw new ValidationError("Ожидается объект операции");
  }

  const type = String(input.type || "");
  if (!ALLOWED_TYPES.has(type)) {
    throw new ValidationError('Поле type должно быть "income" или "expense"');
  }

  const category = String(input.category || "").trim();
  if (!category || category.length > 100) {
    throw new ValidationError("Поле category должно быть непустым и не длиннее 100 символов");
  }

  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new ValidationError("Поле amount должно быть положительным числом");
  }

  const date = String(input.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
    throw new ValidationError("Поле date должно быть в формате YYYY-MM-DD");
  }

  const note = String(input.note ?? "").trim().slice(0, 100);

  let id = Number(input.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    id = await generateId();
  }

  return { id, type, category, amount, date, note };
}

// Общая часть WHERE для фильтров
function buildWhere(filters = {}) {
  const clauses = [];
  const params = [];

  if (filters.type) {
    clauses.push("type = ?");
    params.push(filters.type);
  }
  if (filters.category) {
    clauses.push("category = ?");
    params.push(filters.category);
  }
  if (filters.dateFrom) {
    clauses.push("date >= ?");
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    clauses.push("date <= ?");
    params.push(filters.dateTo);
  }
  if (filters.minAmount !== undefined && filters.minAmount !== null) {
    clauses.push("amount >= ?");
    params.push(filters.minAmount);
  }
  if (filters.maxAmount !== undefined && filters.maxAmount !== null) {
    clauses.push("amount <= ?");
    params.push(filters.maxAmount);
  }
  if (filters.search) {
    clauses.push("(LOWER(category) LIKE ? OR LOWER(note) LIKE ?)");
    const like = `%${String(filters.search).toLowerCase()}%`;
    params.push(like, like);
  }

  return {
    sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "",
    params
  };
}

async function listTransactions(filters = {}) {
  await ready;
  const { sql, params } = buildWhere(filters);
  const order = SORT_MAP[filters.sort] || SORT_MAP["date-desc"];
  return db.prepare(`SELECT id, type, category, amount, date, note FROM transactions${sql} ORDER BY ${order}`)
    .all(...params);
}

async function getTransaction(id) {
  await ready;
  return db.prepare("SELECT id, type, category, amount, date, note FROM transactions WHERE id = ?").get(id);
}

function isDuplicateError(error) {
  const message = String(error && error.message).toLowerCase();
  return message.includes("unique") || message.includes("primary key") || message.includes("constraint failed");
}

async function createTransaction(input) {
  await ready;
  const data = await normalizeTransaction(input);

  let id = data.id;
  // Не перезаписываем существующую запись и устойчивы к гонке INSERT
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await getTransaction(id)) {
      id = await generateId();
    }

    try {
      await db.prepare(`
        INSERT INTO transactions (id, type, category, amount, date, note)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, data.type, data.category, data.amount, data.date, data.note);
      return getTransaction(id);
    } catch (error) {
      if (!isDuplicateError(error) || attempt === 4) throw error;
      id = await generateId();
    }
  }

  throw new Error("Не удалось создать операцию");
}

async function deleteTransaction(id) {
  await ready;
  const numericId = Number(id);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    throw new ValidationError("Некорректный id операции");
  }
  const result = await db.prepare("DELETE FROM transactions WHERE id = ?").run(numericId);
  return result.changes > 0;
}

async function clearTransactions() {
  await ready;
  const result = await db.prepare("DELETE FROM transactions").run();
  return result.changes;
}

async function getStats(filters = {}) {
  await ready;
  const { sql, params } = buildWhere(filters);
  const row = await db.prepare(`
    SELECT
      ROUND(SUM(CASE WHEN type = 'income'  THEN amount ELSE 0 END), 2) AS totalIncome,
      ROUND(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 2) AS totalExpense,
      COUNT(*) AS count
    FROM transactions${sql}
  `).get(...params) || {};

  const totalIncome = Number(row.totalIncome) || 0;
  const totalExpense = Number(row.totalExpense) || 0;

  return {
    totalIncome,
    totalExpense,
    balance: Math.round((totalIncome - totalExpense) * 100) / 100,
    count: Number(row.count) || 0
  };
}

async function getAnalytics(filters = {}) {
  await ready;
  const { sql, params } = buildWhere(filters);

  const byCategoryRows = await db.prepare(`
    SELECT type, category, ROUND(SUM(amount), 2) AS amount
    FROM transactions${sql}
    GROUP BY type, category
    ORDER BY type, amount DESC
  `).all(...params);

  const byCategory = { income: [], expense: [] };
  byCategoryRows.forEach((row) => {
    byCategory[row.type].push({ category: row.category, amount: Number(row.amount) });
  });

  const monthly = await db.prepare(`
    SELECT
      substr(date, 1, 7) AS month,
      ROUND(SUM(CASE WHEN type = 'income'  THEN amount ELSE 0 END), 2) AS income,
      ROUND(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 2) AS expense
    FROM transactions${sql}
    GROUP BY substr(date, 1, 7)
    ORDER BY month ASC
  `).all(...params);

  return {
    stats: await getStats(filters),
    byCategory,
    monthly: monthly.map((row) => ({
      month: row.month,
      income: Number(row.income),
      expense: Number(row.expense)
    }))
  };
}

async function close() {
  await ready;
  await db.close();
}

module.exports = {
  MODE,
  DB_PATH,
  DB_TARGET,
  ready,
  ValidationError,
  listTransactions,
  getTransaction,
  createTransaction,
  deleteTransaction,
  clearTransactions,
  getStats,
  getAnalytics,
  close
};
