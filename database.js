/* ============================================================
   Слой базы данных: локальный SQLite или удалённый Turso (libSQL).
   Поддерживает пользователей, сессии и изоляцию операций по user_id.
   ============================================================ */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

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
const TRANSACTION_SCHEMA_SQL = fs.readFileSync(
  path.join(__dirname, "migrations", "001_create_transactions.sql"),
  "utf8"
);
const AUTH_SCHEMA_SQL = fs.readFileSync(
  path.join(__dirname, "migrations", "002_auth.sql"),
  "utf8"
);

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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

async function ensureUserIdColumn() {
  const columns = await db.prepare("PRAGMA table_info(transactions)").all();
  if (!columns.some((column) => column.name === "user_id")) {
    await db.exec("ALTER TABLE transactions ADD COLUMN user_id INTEGER");
  }
  await db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id, date DESC, id DESC)");
}

// Схема применяется и локально, и в Turso; ретрай помогает при параллельном старте инстансов
const ready = (async () => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await db.exec(TRANSACTION_SCHEMA_SQL);
      await db.exec(AUTH_SCHEMA_SQL);
      await ensureUserIdColumn();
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

class UnauthorizedError extends Error {
  constructor(message = "Требуется авторизация") {
    super(message);
    this.name = "UnauthorizedError";
    this.status = 401;
  }
}

const ALLOWED_TYPES = new Set(["income", "expense"]);
const SORT_MAP = {
  "date-desc": "date DESC, id DESC",
  "date-asc": "date ASC, id ASC",
  "amount-desc": "amount DESC, date DESC",
  "amount-asc": "amount ASC, date DESC"
};

// ---------- Пароли и сессии ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, expectedHex] = String(stored || "").split(":");
  if (!salt || !expectedHex) return false;

  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError("Некорректный email");
  }
  return email;
}

function validatePassword(value) {
  const password = String(value ?? "");
  if (password.length < 6 || password.length > 128) {
    throw new ValidationError("Пароль должен быть от 6 до 128 символов");
  }
  return password;
}

async function generateUserId() {
  let id = Date.now();
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const existing = await db.prepare("SELECT 1 FROM users WHERE id = ?").get(id);
    if (!existing) return id;
    id += 1;
  }
  throw new Error("Не удалось сгенерировать уникальный id пользователя");
}

// ---------- Пользователи ----------
async function getUserByEmail(email) {
  await ready;
  return db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(email);
}

async function getUserById(id) {
  await ready;
  return db.prepare("SELECT id, email FROM users WHERE id = ?").get(id);
}

async function createUser(emailInput, passwordInput) {
  await ready;
  const email = normalizeEmail(emailInput);
  const password = validatePassword(passwordInput);

  if (await getUserByEmail(email)) {
    throw new ValidationError("Пользователь с таким email уже существует");
  }

  const id = await generateUserId();
  await db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)")
    .run(id, email, hashPassword(password));

  // Исторические операции, созданные до авторизации, достаются первому пользователю
  const first = await db.prepare("SELECT MIN(id) AS id FROM users").get();
  if (Number(first.id) === id) {
    await db.prepare("UPDATE transactions SET user_id = ? WHERE user_id IS NULL").run(id);
  }

  return { id, email };
}

async function verifyUserCredentials(emailInput, passwordInput) {
  await ready;
  const email = normalizeEmail(emailInput);
  const password = String(passwordInput ?? "");
  const user = await getUserByEmail(email);
  if (!user || !verifyPassword(password, user.password_hash)) return null;
  return { id: Number(user.id), email: user.email };
}

// ---------- Сессии ----------
async function createSession(userId) {
  await ready;
  const token = crypto.randomBytes(32).toString("hex");
  await db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), userId, Date.now() + SESSION_TTL_MS);
  return token;
}

async function getSessionUser(token) {
  await ready;
  if (!token) return null;

  const tokenHash = hashToken(token);
  const row = await db.prepare(`
    SELECT u.id, u.email, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash);

  if (!row) return null;

  if (Number(row.expires_at) < Date.now()) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    return null;
  }

  return { id: Number(row.id), email: row.email };
}

async function deleteSession(token) {
  await ready;
  if (!token) return;
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

// ---------- Операции ----------
async function generateOperationId() {
  let id = Date.now();
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const existing = await db.prepare("SELECT 1 FROM transactions WHERE id = ?").get(id);
    if (!existing) return id;
    id += 1;
  }
  throw new Error("Не удалось сгенерировать уникальный id операции");
}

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
    id = await generateOperationId();
  }

  return { id, type, category, amount, date, note };
}

function buildWhere(userId, filters = {}) {
  const clauses = ["user_id = ?"];
  const params = [userId];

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

  return { sql: ` WHERE ${clauses.join(" AND ")}`, params };
}

async function listTransactions(userId, filters = {}) {
  await ready;
  const { sql, params } = buildWhere(userId, filters);
  const order = SORT_MAP[filters.sort] || SORT_MAP["date-desc"];
  return db.prepare(`SELECT id, type, category, amount, date, note FROM transactions${sql} ORDER BY ${order}`)
    .all(...params);
}

async function getTransaction(userId, id) {
  await ready;
  return db.prepare(`SELECT id, type, category, amount, date, note FROM transactions WHERE user_id = ? AND id = ?`)
    .get(userId, id);
}

function isDuplicateError(error) {
  const message = String(error && error.message).toLowerCase();
  return message.includes("unique") || message.includes("primary key") || message.includes("constraint failed");
}

async function createTransaction(userId, input) {
  await ready;
  const data = await normalizeTransaction(input);

  let id = data.id;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await getTransaction(userId, id)) {
      id = await generateOperationId();
    }

    try {
      await db.prepare(`
        INSERT INTO transactions (id, user_id, type, category, amount, date, note)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, userId, data.type, data.category, data.amount, data.date, data.note);
      return getTransaction(userId, id);
    } catch (error) {
      if (!isDuplicateError(error) || attempt === 4) throw error;
      id = await generateOperationId();
    }
  }

  throw new Error("Не удалось создать операцию");
}

async function deleteTransaction(userId, id) {
  await ready;
  const numericId = Number(id);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    throw new ValidationError("Некорректный id операции");
  }
  const result = await db.prepare("DELETE FROM transactions WHERE user_id = ? AND id = ?")
    .run(userId, numericId);
  return result.changes > 0;
}

async function clearTransactions(userId) {
  await ready;
  const result = await db.prepare("DELETE FROM transactions WHERE user_id = ?").run(userId);
  return result.changes;
}

async function getStats(userId, filters = {}) {
  await ready;
  const { sql, params } = buildWhere(userId, filters);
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

async function getAnalytics(userId, filters = {}) {
  await ready;
  const { sql, params } = buildWhere(userId, filters);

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
    stats: await getStats(userId, filters),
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
  UnauthorizedError,
  createUser,
  verifyUserCredentials,
  getSessionUser,
  createSession,
  deleteSession,
  listTransactions,
  getTransaction,
  createTransaction,
  deleteTransaction,
  clearTransactions,
  getStats,
  getAnalytics,
  close
};
