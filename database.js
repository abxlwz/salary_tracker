/* ============================================================
   Работа с SQLite (встроенный модуль node:sqlite, Node.js >= 22.5)
   ============================================================ */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, "finance.db");

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS transactions (
    id         INTEGER PRIMARY KEY,
    type       TEXT    NOT NULL CHECK (type IN ('income', 'expense')),
    category   TEXT    NOT NULL,
    amount     REAL    NOT NULL CHECK (amount > 0),
    date       TEXT    NOT NULL,
    note       TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
`);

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

// Проверка и нормализация одной операции
function normalizeTransaction(input) {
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
    id = generateId();
  }

  return { id, type, category, amount, date, note };
}

function generateId() {
  let id = Date.now();
  while (db.prepare("SELECT 1 FROM transactions WHERE id = ?").get(id)) {
    id += 1;
  }
  return id;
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

const toPlain = (row) => ({ ...row });

function listTransactions(filters = {}) {
  const { sql, params } = buildWhere(filters);
  const order = SORT_MAP[filters.sort] || SORT_MAP["date-desc"];
  return db.prepare(`SELECT id, type, category, amount, date, note FROM transactions${sql} ORDER BY ${order}`)
    .all(...params)
    .map(toPlain);
}

function getTransaction(id) {
  const row = db.prepare("SELECT id, type, category, amount, date, note FROM transactions WHERE id = ?").get(id);
  return row ? toPlain(row) : null;
}

function createTransaction(input) {
  const data = normalizeTransaction(input);

  let id = data.id;
  if (getTransaction(id)) {
    // Не перезаписываем существующую запись
    id = generateId();
  }

  db.prepare(`
    INSERT INTO transactions (id, type, category, amount, date, note)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, data.type, data.category, data.amount, data.date, data.note);

  return getTransaction(id);
}

function deleteTransaction(id) {
  const numericId = Number(id);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    throw new ValidationError("Некорректный id операции");
  }
  return db.prepare("DELETE FROM transactions WHERE id = ?").run(numericId).changes > 0;
}

function clearTransactions() {
  return db.prepare("DELETE FROM transactions").run().changes;
}

function getStats(filters = {}) {
  const { sql, params } = buildWhere(filters);
  const row = db.prepare(`
    SELECT
      ROUND(SUM(CASE WHEN type = 'income'  THEN amount ELSE 0 END), 2) AS totalIncome,
      ROUND(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 2) AS totalExpense,
      COUNT(*) AS count
    FROM transactions${sql}
  `).get(...params);

  const totalIncome = Number(row.totalIncome) || 0;
  const totalExpense = Number(row.totalExpense) || 0;

  return {
    totalIncome,
    totalExpense,
    balance: Math.round((totalIncome - totalExpense) * 100) / 100,
    count: Number(row.count) || 0
  };
}

function getAnalytics(filters = {}) {
  const { sql, params } = buildWhere(filters);

  const byCategoryRows = db.prepare(`
    SELECT type, category, ROUND(SUM(amount), 2) AS amount
    FROM transactions${sql}
    GROUP BY type, category
    ORDER BY type, amount DESC
  `).all(...params);

  const byCategory = { income: [], expense: [] };
  byCategoryRows.forEach((row) => {
    byCategory[row.type].push({ category: row.category, amount: Number(row.amount) });
  });

  const monthly = db.prepare(`
    SELECT
      substr(date, 1, 7) AS month,
      ROUND(SUM(CASE WHEN type = 'income'  THEN amount ELSE 0 END), 2) AS income,
      ROUND(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 2) AS expense
    FROM transactions${sql}
    GROUP BY substr(date, 1, 7)
    ORDER BY month ASC
  `).all(...params).map((row) => ({
    month: row.month,
    income: Number(row.income),
    expense: Number(row.expense)
  }));

  return { stats: getStats(filters), byCategory, monthly };
}

function close() {
  db.close();
}

module.exports = {
  DB_PATH,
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
