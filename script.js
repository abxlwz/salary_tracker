/* ============================================================
   Личный финансовый трекер — общая логика для трёх страниц:
   главная (дашборд + форма), транзакции (фильтры), аналитика.
   ============================================================ */
(() => {
  "use strict";

  // ---------- Константы ----------
  const STORAGE_KEY = "finance_transactions";
  const USER_KEY = "finance_user_id";
  const LOGIN_PAGE = "login.html";
  const CURRENCY = "сум"; // Узбекские сумы

  const EXPENSE_CATEGORIES = [
    { name: "Аренда", emoji: "🏠" },
    { name: "Продукты", emoji: "🛒" },
    { name: "Проезд", emoji: "🚌" },
    { name: "Коммуналка", emoji: "💡" },
    { name: "Развлечения", emoji: "🎮" },
    { name: "Здоровье", emoji: "💊" },
    { name: "Одежда", emoji: "👕" },
    { name: "Другое", emoji: "📦" }
  ];

  const INCOME_CATEGORIES = [
    { name: "Зарплата", emoji: "💼" },
    { name: "Подработка", emoji: "🛠️" },
    { name: "Премия", emoji: "🎁" },
    { name: "Подарок", emoji: "💝" },
    { name: "Инвестиции", emoji: "📈" },
    { name: "Другое", emoji: "📦" }
  ];

  // Неоновые цвета для тёмной темы
  const CHART_COLORS = [
    "#38bdf8", "#34d399", "#fbbf24", "#a78bfa", "#f472b6",
    "#22d3ee", "#a3e635", "#fb7185", "#818cf8", "#fb923c"
  ];

  const MONTHS_SHORT = [
    "Янв", "Фев", "Мар", "Апр", "Май", "Июн",
    "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"
  ];

  // Кэш DOM-элементов текущей страницы и служебные флаги
  const elements = {};
  let storageWarningShown = false;
  let successTimer = null;
  let pendingRequest = null;
  let currentUser = null;
  let authReady = false;

  const round2 = (value) => Math.round(value * 100) / 100;
  const getCategories = (type) => (type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES);

  // Все уникальные категории для фильтра
  function getAllCategories() {
    const seen = new Set();
    const result = [];
    [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].forEach((item) => {
      if (!seen.has(item.name)) {
        seen.add(item.name);
        result.push(item);
      }
    });
    return result;
  }

  function getEmoji(type, category) {
    const found = getCategories(type).find((item) => item.name === category);
    return found ? found.emoji : "📦";
  }

  function warnStorageUnavailable() {
    if (storageWarningShown) return;
    storageWarningShown = true;
    alert("Не удалось обратиться к localStorage. Данные не будут сохранены после перезагрузки.");
  }

  // ---------- Работа с данными: API + локальный кэш ----------
  // При запуске через Node.js (http://localhost:3000) данные хранятся в SQLite.
  // При открытии файла напрямую (file://) используется localStorage как офлайн-кэш.
  function apiAvailable() {
    return window.location.protocol === "http:" || window.location.protocol === "https:";
  }

  function cacheTransactions(transactions) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(transactions));
    } catch (error) {
      warnStorageUnavailable();
    }
  }

  function normalizeTransaction(item) {
    const amount = Math.round(Number(item.amount) * 100) / 100;
    if (item.type !== "income" && item.type !== "expense") return null;
    if (!Number.isFinite(amount) || amount <= 0) return null;

    return {
      id: Number(item.id),
      type: item.type,
      category: String(item.category || ""),
      amount,
      date: String(item.date || ""),
      note: String(item.note || "")
    };
  }

  function loadTransactions() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      warnStorageUnavailable();
      return [];
    }

    if (raw === null) return [];

    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeTransaction).filter(Boolean);
    } catch (error) {
      // Поврежденные данные не должны ломать приложение
      return [];
    }
  }

  function isLoginPage() {
    return document.getElementById("login-form") !== null;
  }

  function getNextPage() {
    const params = new URLSearchParams(window.location.search);
    const next = params.get("next") || "index.html";
    const allowed = ["index.html", "transactions.html", "analytics.html"];
    return allowed.includes(next) ? next : "index.html";
  }

  function redirectToLogin() {
    if (isLoginPage()) return;
    const current = window.location.pathname.split("/").pop() || "index.html";
    const next = encodeURIComponent(current || "index.html");
    window.location.replace(`${LOGIN_PAGE}?next=${next}`);
  }

  // При смене пользователя локальный кэш очищается — чужие данные не должны оставаться на экране
  function rememberUser(user) {
    try {
      const previous = localStorage.getItem(USER_KEY);
      if (previous !== String(user.id)) {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.setItem(USER_KEY, String(user.id));
      }
    } catch (error) {
      warnStorageUnavailable();
    }
  }

  function forgetUser() {
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(USER_KEY);
    } catch (error) {
      warnStorageUnavailable();
    }
  }

  async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      credentials: "same-origin",
      headers: options.body ? { "Content-Type": "application/json" } : {}
    });
    const data = await response.json().catch(() => ({}));

    if (response.status === 401 && !url.startsWith("/api/auth/")) {
      redirectToLogin();
      throw new Error("Требуется авторизация");
    }
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  // ---------- Авторизация ----------
  function updateUserBar() {
    if (elements.userEmail && currentUser) {
      elements.userEmail.textContent = currentUser.email;
      elements.userBar?.classList.remove("hidden");
    }
  }

  async function checkAuth() {
    try {
      const data = await apiRequest("/api/auth/me");
      currentUser = data.user || null;
      if (!currentUser) {
        redirectToLogin();
        return false;
      }
      rememberUser(currentUser);
      updateUserBar();
      authReady = true;
      return true;
    } catch (error) {
      console.warn("Не удалось проверить авторизацию:", error.message);
      redirectToLogin();
      return false;
    }
  }

  function initUserBar() {
    elements.userBar = document.getElementById("user-bar");
    elements.userEmail = document.getElementById("user-email");
    elements.logoutBtn = document.getElementById("logout-btn");

    elements.logoutBtn?.addEventListener("click", async () => {
      if (apiAvailable()) {
        try {
          await apiRequest("/api/auth/logout", { method: "POST" });
        } catch (error) {
          console.warn("Не удалось выйти на сервере:", error.message);
        }
      }
      forgetUser();
      currentUser = null;
      authReady = false;
      window.location.replace(LOGIN_PAGE);
    });
  }

  function showAuthError(message) {
    if (!elements.authError) return;
    elements.authError.textContent = message;
    elements.authError.classList.remove("hidden");
  }

  function clearAuthError() {
    if (!elements.authError) return;
    elements.authError.textContent = "";
    elements.authError.classList.add("hidden");
  }

  async function submitAuth(url, body) {
    if (!apiAvailable()) {
      showAuthError("Авторизация доступна только на сайте");
      return;
    }

    try {
      const data = await apiRequest(url, {
        method: "POST",
        body: JSON.stringify(body)
      });
      rememberUser(data.user);
      window.location.replace(getNextPage());
    } catch (error) {
      showAuthError(error.message);
    }
  }

  function initLoginPage() {
    const loginForm = document.getElementById("login-form");
    if (!loginForm) return false;

    elements.loginForm = loginForm;
    elements.registerForm = document.getElementById("register-form");
    elements.loginTab = document.getElementById("login-tab");
    elements.registerTab = document.getElementById("register-tab");
    elements.authError = document.getElementById("auth-error");

    const showPanel = (mode) => {
      const isLogin = mode === "login";
      elements.loginForm.classList.toggle("hidden", !isLogin);
      elements.registerForm.classList.toggle("hidden", isLogin);
      elements.loginTab.classList.toggle("active", isLogin);
      elements.registerTab.classList.toggle("active", !isLogin);
      elements.loginTab.setAttribute("aria-selected", String(isLogin));
      elements.registerTab.setAttribute("aria-selected", String(!isLogin));
      clearAuthError();
    };

    elements.loginTab.addEventListener("click", () => showPanel("login"));
    elements.registerTab.addEventListener("click", () => showPanel("register"));

    elements.loginForm.addEventListener("submit", (event) => {
      event.preventDefault();
      clearAuthError();
      const email = document.getElementById("login-email").value.trim();
      const password = document.getElementById("login-password").value;
      if (!email || !password) {
        showAuthError("Введите email и пароль");
        return;
      }
      submitAuth("/api/auth/login", { email, password });
    });

    elements.registerForm.addEventListener("submit", (event) => {
      event.preventDefault();
      clearAuthError();
      const email = document.getElementById("register-email").value.trim();
      const password = document.getElementById("register-password").value;
      const confirmation = document.getElementById("register-confirm").value;

      if (!email || !password) {
        showAuthError("Введите email и пароль");
        return;
      }
      if (password.length < 6) {
        showAuthError("Пароль должен быть не короче 6 символов");
        return;
      }
      if (password !== confirmation) {
        showAuthError("Пароли не совпадают");
        return;
      }
      submitAuth("/api/auth/register", { email, password });
    });

    return true;
  }

  // Загружаем операции из SQLite и обновляем локальный кэш/экран
  async function syncFromApi() {
    if (!apiAvailable()) return;

    try {
      const data = await apiRequest("/api/transactions");
      const transactions = data.transactions.map(normalizeTransaction).filter(Boolean);
      cacheTransactions(transactions);
      renderAll(transactions);
    } catch (error) {
      console.warn("Не удалось загрузить данные с сервера:", error.message);
    }
  }

  function scheduleSync() {
    if (pendingRequest) clearTimeout(pendingRequest);
    pendingRequest = setTimeout(() => {
      pendingRequest = null;
      syncFromApi();
    }, 80);
  }

  async function addTransaction(data) {
    const transactions = loadTransactions();

    let id = Date.now();
    // Защита от одинаковых id при добавлении в одну миллисекунду
    while (transactions.some((item) => item.id === id)) {
      id += 1;
    }

    const transaction = normalizeTransaction({ ...data, id });

    if (apiAvailable()) {
      try {
        const result = await apiRequest("/api/transactions", {
          method: "POST",
          body: JSON.stringify(transaction)
        });
        cacheTransactions([normalizeTransaction(result.transaction), ...transactions].filter(Boolean));
        scheduleSync();
        return;
      } catch (error) {
        console.warn("Не удалось сохранить на сервере:", error.message);
      }
    }

    // Офлайн-режим: сохраняем в локальный кэш
    cacheTransactions([transaction, ...transactions].filter(Boolean));
    renderAll();
  }

  async function deleteTransaction(id) {
    if (apiAvailable()) {
      try {
        await apiRequest(`/api/transactions/${encodeURIComponent(id)}`, { method: "DELETE" });
        scheduleSync();
        return;
      } catch (error) {
        console.warn("Не удалось удалить на сервере:", error.message);
      }
    }

    const transactions = loadTransactions().filter((item) => item.id !== id);
    cacheTransactions(transactions);
    renderAll();
  }

  async function clearAllTransactions() {
    if (apiAvailable()) {
      try {
        await apiRequest("/api/transactions", { method: "DELETE" });
        scheduleSync();
        return;
      } catch (error) {
        console.warn("Не удалось очистить данные на сервере:", error.message);
      }
    }

    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      warnStorageUnavailable();
    }
    renderAll();
  }

  // ---------- Расчеты ----------
  function calculateStats(transactions) {
    const totalIncome = round2(
      transactions.reduce((sum, item) => {
        const amount = Number(item.amount);
        return item.type === "income" && Number.isFinite(amount) ? sum + amount : sum;
      }, 0)
    );

    const totalExpense = round2(
      transactions.reduce((sum, item) => {
        const amount = Number(item.amount);
        return item.type === "expense" && Number.isFinite(amount) ? sum + amount : sum;
      }, 0)
    );

    return {
      totalIncome,
      totalExpense,
      balance: round2(totalIncome - totalExpense)
    };
  }

  // ---------- Форматирование ----------
  // 1500.5 → "1 500,50 сум" (разделитель тысяч — неразрывный пробел)
  function formatCurrency(amount) {
    const value = Number.isFinite(amount) ? amount : 0;
    const sign = value < 0 ? "-" : "";
    const [whole, fraction = "00"] = Math.abs(value).toFixed(2).split(".");
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
    return `${sign}${grouped},${fraction} ${CURRENCY}`;
  }

  function formatAmount(amount, type) {
    const sign = type === "income" ? "+" : "-";
    return `${sign}${formatCurrency(Math.abs(amount))}`;
  }

  function formatDate(dateString) {
    const parts = String(dateString).split("-");
    if (parts.length !== 3) return String(dateString);
    const [year, month, day] = parts;
    return `${day}.${month}.${year}`;
  }

  // Сегодняшняя дата в формате YYYY-MM-DD (без сдвига UTC)
  function getTodayString() {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  function parseDate(dateString) {
    const parts = String(dateString || "").split("-");
    if (parts.length !== 3) return null;
    const [year, month, day] = parts.map(Number);
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
    return new Date(year, month - 1, day);
  }

  // ---------- Общий рендеринг ----------
  function renderAll(transactions = loadTransactions()) {
    if (elements.balanceValue) renderDashboard(transactions);
    if (elements.transactionsList) renderTransactionsPage(transactions);
    if (elements.analyticsCards) renderAnalytics(transactions);
  }

  // ============================================================
  // ГЛАВНАЯ: дашборд и форма добавления
  // ============================================================
  function renderDashboard(transactions) {
    const { totalIncome, totalExpense, balance } = calculateStats(transactions);

    elements.balanceValue.textContent = formatCurrency(balance);
    elements.incomeValue.textContent = formatCurrency(totalIncome);
    elements.expenseValue.textContent = formatCurrency(totalExpense);

    elements.balanceValue.classList.toggle("negative", balance < 0);
    elements.balanceValue.classList.toggle("positive", balance >= 0);
  }

  function renderCategoryOptions(type) {
    elements.categorySelect.replaceChildren();

    getCategories(type).forEach(({ name, emoji }) => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = `${emoji} ${name}`;
      elements.categorySelect.append(option);
    });
  }

  function showFormSuccess() {
    elements.formSuccess.classList.remove("hidden");
    if (successTimer) clearTimeout(successTimer);
    successTimer = setTimeout(() => elements.formSuccess.classList.add("hidden"), 6000);
  }

  function hideFormSuccess() {
    if (successTimer) clearTimeout(successTimer);
    elements.formSuccess.classList.add("hidden");
  }

  function showFormError(message) {
    elements.formError.textContent = message;
    elements.formError.classList.remove("hidden");
  }

  function clearFormError() {
    elements.formError.textContent = "";
    elements.formError.classList.add("hidden");
  }

  function handleSubmit(event) {
    event.preventDefault();
    clearFormError();
    hideFormSuccess();

    const checked = elements.form.querySelector('input[name="type"]:checked');
    const type = checked ? checked.value : "expense";
    const category = elements.categorySelect.value;
    const date = elements.dateInput.value;
    const note = elements.noteInput.value.trim();

    // Поддерживаем ввод суммы через запятую и округляем до 2 знаков
    const rawAmount = String(elements.amountInput.value).trim().replace(",", ".");
    const amount = Math.round(parseFloat(rawAmount) * 100) / 100;

    if (!category) {
      showFormError("Выберите категорию");
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      showFormError("Введите сумму больше нуля");
      return;
    }
    if (!date) {
      showFormError("Укажите дату");
      return;
    }

    addTransaction({ type, category, amount, date, note });

    // Сбрасываем форму, сохраняя выбранный тип и дату
    elements.form.reset();
    const typeRadio = elements.form.querySelector(`input[name="type"][value="${type}"]`);
    if (typeRadio) typeRadio.checked = true;
    elements.dateInput.value = date;
    renderCategoryOptions(type);
    elements.amountInput.focus();
    showFormSuccess();
  }

  function initHomePage() {
    elements.form = document.getElementById("transaction-form");
    if (!elements.form) return;

    elements.categorySelect = document.getElementById("category-select");
    elements.amountInput = document.getElementById("amount-input");
    elements.dateInput = document.getElementById("date-input");
    elements.noteInput = document.getElementById("note-input");
    elements.formError = document.getElementById("form-error");
    elements.formSuccess = document.getElementById("form-success");
    elements.balanceValue = document.getElementById("balance-value");
    elements.incomeValue = document.getElementById("income-value");
    elements.expenseValue = document.getElementById("expense-value");

    elements.dateInput.value = getTodayString();
    renderCategoryOptions("expense");

    elements.form.addEventListener("submit", handleSubmit);
    elements.form.querySelectorAll('input[name="type"]').forEach((radio) => {
      radio.addEventListener("change", (event) => {
        hideFormSuccess();
        renderCategoryOptions(event.target.value);
      });
    });
  }

  // ============================================================
  // ТРАНЗАКЦИИ: список с фильтрами
  // ============================================================
  // Создаем карточку через DOM API: пользовательские строки вставляются через textContent (XSS-безопасно)
  function createTransactionCard(transaction) {
    const { type, category, amount, date, note } = transaction;

    const card = document.createElement("li");
    card.className = `transaction-card ${type === "income" ? "income" : "expense"}`;
    card.dataset.id = String(transaction.id);

    const info = document.createElement("div");
    info.className = "transaction-info";

    const emojiElement = document.createElement("span");
    emojiElement.className = "transaction-emoji";
    emojiElement.textContent = getEmoji(type, category);

    const details = document.createElement("div");
    details.className = "transaction-details";

    const categoryElement = document.createElement("div");
    categoryElement.className = "transaction-category";
    categoryElement.textContent = category;

    const meta = document.createElement("div");
    meta.className = "transaction-meta";

    const dateElement = document.createElement("span");
    dateElement.className = "transaction-date";
    dateElement.textContent = formatDate(date);
    meta.append(dateElement);

    if (note) {
      const noteElement = document.createElement("span");
      noteElement.className = "transaction-note";
      noteElement.textContent = note;
      meta.append(noteElement);
    }

    details.append(categoryElement, meta);
    info.append(emojiElement, details);

    const right = document.createElement("div");
    right.className = "transaction-right";

    const amountElement = document.createElement("span");
    amountElement.className = "transaction-amount";
    amountElement.textContent = formatAmount(amount, type);

    const deleteButton = document.createElement("button");
    deleteButton.className = "delete-btn";
    deleteButton.type = "button";
    deleteButton.setAttribute("aria-label", "Удалить");
    deleteButton.textContent = "🗑️";

    right.append(amountElement, deleteButton);
    card.append(info, right);
    return card;
  }

  function readFilters() {
    const parseFilterAmount = (value) => {
      const number = parseFloat(String(value).replace(",", "."));
      return Number.isFinite(number) ? number : null;
    };

    return {
      type: elements.filterType.value,
      category: elements.filterCategory.value,
      dateFrom: elements.filterDateFrom.value,
      dateTo: elements.filterDateTo.value,
      search: elements.filterSearch.value.trim().toLowerCase(),
      amountMin: parseFilterAmount(elements.filterAmountMin.value),
      amountMax: parseFilterAmount(elements.filterAmountMax.value),
      sort: elements.filterSort.value
    };
  }

  function filterTransactions(transactions, filters) {
    return transactions.filter((item) => {
      const amount = Number(item.amount);
      const date = String(item.date);
      const category = String(item.category);
      const note = String(item.note || "").toLowerCase();

      if (filters.type && item.type !== filters.type) return false;
      if (filters.category && category !== filters.category) return false;
      if (filters.dateFrom && date < filters.dateFrom) return false;
      if (filters.dateTo && date > filters.dateTo) return false;
      if (filters.amountMin !== null && amount < filters.amountMin) return false;
      if (filters.amountMax !== null && amount > filters.amountMax) return false;
      if (filters.search && !category.toLowerCase().includes(filters.search) && !note.includes(filters.search)) {
        return false;
      }
      return true;
    });
  }

  function sortTransactions(transactions, sortMode) {
    const sorted = [...transactions];

    switch (sortMode) {
      case "date-asc":
        sorted.sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.id) - Number(b.id));
        break;
      case "amount-desc":
        sorted.sort((a, b) => Number(b.amount) - Number(a.amount) || String(b.date).localeCompare(String(a.date)));
        break;
      case "amount-asc":
        sorted.sort((a, b) => Number(a.amount) - Number(b.amount) || String(b.date).localeCompare(String(a.date)));
        break;
      default:
        // Сначала новые даты, при равных датах — новые id
        sorted.sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id));
    }

    return sorted;
  }

  function renderFilterSummary(filtered, all) {
    const stats = calculateStats(filtered);
    const parts = [`Найдено: ${filtered.length}`];

    if (filtered.length !== all.length) parts.push(`из ${all.length}`);
    parts.push(`Доходы: ${formatCurrency(stats.totalIncome)}`);
    parts.push(`Расходы: ${formatCurrency(stats.totalExpense)}`);

    elements.filterSummary.textContent = parts.join(" · ");
  }

  function renderTransactionsPage(transactions = loadTransactions()) {
    const filters = readFilters();
    const filtered = sortTransactions(filterTransactions(transactions, filters), filters.sort);

    const fragment = document.createDocumentFragment();
    filtered.forEach((transaction) => fragment.append(createTransactionCard(transaction)));
    elements.transactionsList.replaceChildren(fragment);

    const isEmpty = filtered.length === 0;
    elements.emptyState.classList.toggle("hidden", !isEmpty);
    elements.emptyState.textContent = transactions.length === 0
      ? "Пока нет операций"
      : "По выбранным фильтрам ничего не найдено";

    renderFilterSummary(filtered, transactions);
  }

  function renderFilterCategoryOptions() {
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "Все категории";
    elements.filterCategory.replaceChildren(all);

    getAllCategories().forEach(({ name, emoji }) => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = `${emoji} ${name}`;
      elements.filterCategory.append(option);
    });
  }

  function resetFilters() {
    elements.filterType.value = "";
    elements.filterCategory.value = "";
    elements.filterSearch.value = "";
    elements.filterDateFrom.value = "";
    elements.filterDateTo.value = "";
    elements.filterAmountMin.value = "";
    elements.filterAmountMax.value = "";
    elements.filterSort.value = "date-desc";
    renderTransactionsPage();
  }

  function handleListClick(event) {
    const deleteButton = event.target.closest(".delete-btn");
    if (!deleteButton) return;

    const card = deleteButton.closest(".transaction-card");
    if (!card) return;

    const id = Number(card.dataset.id);
    if (confirm("Удалить операцию?")) {
      deleteTransaction(id);
    }
  }

  function handleClearAll() {
    if (confirm("Удалить ВСЕ операции? Это действие нельзя отменить.")) {
      clearAllTransactions();
    }
  }

  function initTransactionsPage() {
    elements.filtersForm = document.getElementById("filters-form");
    if (!elements.filtersForm) return;

    elements.filterType = document.getElementById("filter-type");
    elements.filterCategory = document.getElementById("filter-category");
    elements.filterSearch = document.getElementById("filter-search");
    elements.filterDateFrom = document.getElementById("filter-date-from");
    elements.filterDateTo = document.getElementById("filter-date-to");
    elements.filterAmountMin = document.getElementById("filter-amount-min");
    elements.filterAmountMax = document.getElementById("filter-amount-max");
    elements.filterSort = document.getElementById("filter-sort");
    elements.filterSummary = document.getElementById("filter-summary");
    elements.resetFiltersBtn = document.getElementById("reset-filters-btn");
    elements.transactionsList = document.getElementById("transactions-list");
    elements.emptyState = document.getElementById("empty-state");
    elements.clearAllBtn = document.getElementById("clear-all-btn");

    renderFilterCategoryOptions();

    // Enter в поле поиска не должен перезагружать страницу
    elements.filtersForm.addEventListener("submit", (event) => event.preventDefault());

    const controls = [
      elements.filterType, elements.filterCategory, elements.filterSearch,
      elements.filterDateFrom, elements.filterDateTo,
      elements.filterAmountMin, elements.filterAmountMax, elements.filterSort
    ];

    controls.forEach((control) => {
      const eventName = control.tagName === "SELECT" ? "change" : "input";
      control.addEventListener(eventName, () => renderTransactionsPage());
    });

    elements.resetFiltersBtn.addEventListener("click", resetFilters);
    elements.transactionsList.addEventListener("click", handleListClick);
    elements.clearAllBtn.addEventListener("click", handleClearAll);
  }

  // ============================================================
  // АНАЛИТИКА: показатели, диаграммы и детализация
  // ============================================================
  function getAnalyticsType() {
    const checked = document.querySelector('input[name="analytics-type"]:checked');
    return checked ? checked.value : "expense";
  }

  function getPeriodTransactions(transactions) {
    const period = elements.analyticsPeriod.value;
    if (period === "all") return transactions;

    const now = new Date();
    let from = null;
    let to = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    switch (period) {
      case "month":
        from = new Date(now.getFullYear(), now.getMonth(), 1);
        break;
      case "30d":
        from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
        break;
      case "90d":
        from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89);
        break;
      case "365d":
        from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 364);
        break;
      case "custom":
        from = parseDate(elements.analyticsDateFrom.value);
        const customTo = parseDate(elements.analyticsDateTo.value);
        to = customTo ? new Date(customTo.getFullYear(), customTo.getMonth(), customTo.getDate(), 23, 59, 59, 999) : null;
        break;
    }

    return transactions.filter((item) => {
      const date = parseDate(item.date);
      if (!date) return false;
      return (!from || date >= from) && (!to || date <= to);
    });
  }

  function renderAnalyticsCards(transactions) {
    const { totalIncome, totalExpense, balance } = calculateStats(transactions);
    const savingsRate = totalIncome > 0 ? Math.round((balance / totalIncome) * 100) : null;

    elements.analyticsBalance.textContent = formatCurrency(balance);
    elements.analyticsIncome.textContent = formatCurrency(totalIncome);
    elements.analyticsExpense.textContent = formatCurrency(totalExpense);
    elements.analyticsSavings.textContent = formatCurrency(balance);
    elements.analyticsRate.textContent = savingsRate === null ? "—" : `${savingsRate} %`;
    elements.analyticsCount.textContent = String(transactions.length);

    elements.analyticsBalance.classList.toggle("negative", balance < 0);
    elements.analyticsSavings.classList.toggle("negative", balance < 0);
  }

  function summarizeByCategory(transactions, type) {
    const sums = new Map();

    transactions.forEach((item) => {
      if (item.type !== type) return;
      const amount = Number(item.amount);
      if (!Number.isFinite(amount)) return;
      sums.set(item.category, round2((sums.get(item.category) || 0) + amount));
    });

    return [...sums.entries()]
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount);
  }

  function renderDonut(transactions, type) {
    const items = summarizeByCategory(transactions, type);
    const total = round2(items.reduce((sum, item) => sum + item.amount, 0));

    if (total > 0) {
      let start = 0;
      const stops = items.map((item, index) => {
        const end = start + (item.amount / total) * 100;
        const stop = `${CHART_COLORS[index % CHART_COLORS.length]} ${start}% ${end}%`;
        start = end;
        return stop;
      });
      elements.donutChart.style.background = `conic-gradient(${stops.join(", ")})`;
    } else {
      elements.donutChart.style.background = "conic-gradient(var(--color-border) 0% 100%)";
    }

    elements.donutTotal.textContent = formatCurrency(total);
    elements.donutCaption.textContent = type === "income" ? "Доходы" : "Расходы";

    const fragment = document.createDocumentFragment();

    if (items.length === 0) {
      const empty = document.createElement("li");
      empty.className = "legend-empty";
      empty.textContent = "Нет данных за период";
      fragment.append(empty);
    } else {
      items.forEach((item, index) => {
        const row = document.createElement("li");
        row.className = "legend-item";

        const dot = document.createElement("span");
        dot.className = "legend-dot";
        dot.style.background = CHART_COLORS[index % CHART_COLORS.length];
        dot.style.color = CHART_COLORS[index % CHART_COLORS.length];

        const name = document.createElement("span");
        name.className = "legend-name";
        name.textContent = `${getEmoji(type, item.category)} ${item.category}`;

        const value = document.createElement("span");
        value.className = "legend-value";
        value.textContent = `${Math.round((item.amount / total) * 100)} %`;

        row.append(dot, name, value);
        fragment.append(row);
      });
    }

    elements.donutLegend.replaceChildren(fragment);
  }

  function renderBreakdown(transactions, type) {
    const items = summarizeByCategory(transactions, type);
    const total = items.reduce((sum, item) => sum + item.amount, 0);
    const fragment = document.createDocumentFragment();

    if (items.length === 0) {
      const empty = document.createElement("li");
      empty.className = "breakdown-empty";
      empty.textContent = "Нет данных за период";
      fragment.append(empty);
    } else {
      items.forEach((item, index) => {
        const row = document.createElement("li");
        row.className = "breakdown-row";

        const top = document.createElement("div");
        top.className = "breakdown-top";

        const name = document.createElement("span");
        name.textContent = `${getEmoji(type, item.category)} ${item.category}`;

        const value = document.createElement("span");
        value.textContent = `${formatCurrency(item.amount)} · ${Math.round((item.amount / total) * 100)} %`;

        top.append(name, value);

        const track = document.createElement("div");
        track.className = "breakdown-track";

        const fill = document.createElement("div");
        fill.className = "breakdown-fill";
        fill.style.background = CHART_COLORS[index % CHART_COLORS.length];
        fill.style.color = CHART_COLORS[index % CHART_COLORS.length];
        fill.style.width = `${Math.max(2, (item.amount / total) * 100)}%`;

        track.append(fill);
        row.append(top, track);
        fragment.append(row);
      });
    }

    elements.categoryBreakdown.replaceChildren(fragment);
  }

  function renderMonthlyChart(transactions) {
    const now = new Date();
    const months = [];

    for (let offset = 5; offset >= 0; offset -= 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      months.push({ key, label: MONTHS_SHORT[date.getMonth()] });
    }

    const data = months.map((month) => {
      const stats = calculateStats(transactions.filter((item) => String(item.date).slice(0, 7) === month.key));
      return { ...month, income: stats.totalIncome, expense: stats.totalExpense };
    });

    const max = Math.max(1, ...data.flatMap((item) => [item.income, item.expense]));
    const fragment = document.createDocumentFragment();

    data.forEach((item) => {
      const column = document.createElement("div");
      column.className = "chart-column";

      const pair = document.createElement("div");
      pair.className = "bar-pair";

      const incomeBar = document.createElement("div");
      incomeBar.className = "bar bar-income";
      incomeBar.style.height = `${Math.max(2, (item.income / max) * 100)}%`;
      incomeBar.title = `Доходы: ${formatCurrency(item.income)}`;

      const expenseBar = document.createElement("div");
      expenseBar.className = "bar bar-expense";
      expenseBar.style.height = `${Math.max(2, (item.expense / max) * 100)}%`;
      expenseBar.title = `Расходы: ${formatCurrency(item.expense)}`;

      pair.append(incomeBar, expenseBar);

      const label = document.createElement("span");
      label.className = "chart-label";
      label.textContent = item.label;

      column.append(pair, label);
      fragment.append(column);
    });

    elements.monthlyChart.replaceChildren(fragment);
  }

  function renderAnalytics(transactions) {
    const periodTransactions = getPeriodTransactions(transactions);
    const type = getAnalyticsType();

    renderAnalyticsCards(periodTransactions);
    renderDonut(periodTransactions, type);
    renderBreakdown(periodTransactions, type);
    renderMonthlyChart(periodTransactions);

    elements.analyticsEmpty.classList.toggle("hidden", periodTransactions.length !== 0);
    elements.customDates.classList.toggle("hidden", elements.analyticsPeriod.value !== "custom");
  }

  function initAnalyticsPage() {
    elements.analyticsCards = document.getElementById("analytics-cards");
    if (!elements.analyticsCards) return;

    elements.analyticsPeriod = document.getElementById("analytics-period");
    elements.customDates = document.getElementById("custom-dates");
    elements.analyticsDateFrom = document.getElementById("analytics-date-from");
    elements.analyticsDateTo = document.getElementById("analytics-date-to");
    elements.analyticsBalance = document.getElementById("analytics-balance");
    elements.analyticsIncome = document.getElementById("analytics-income");
    elements.analyticsExpense = document.getElementById("analytics-expense");
    elements.analyticsSavings = document.getElementById("analytics-savings");
    elements.analyticsRate = document.getElementById("analytics-rate");
    elements.analyticsCount = document.getElementById("analytics-count");
    elements.analyticsEmpty = document.getElementById("analytics-empty");
    elements.donutChart = document.getElementById("donut-chart");
    elements.donutTotal = document.getElementById("donut-total");
    elements.donutCaption = document.getElementById("donut-caption");
    elements.donutLegend = document.getElementById("donut-legend");
    elements.monthlyChart = document.getElementById("monthly-chart");
    elements.categoryBreakdown = document.getElementById("category-breakdown");

    const refresh = () => renderAnalytics(loadTransactions());
    const refreshFromApi = () => {
      if (!apiAvailable()) {
        refresh();
        return;
      }
      apiRequest("/api/analytics")
        .then((data) => {
          const transactions = data.allTransactions || [];
          // Используем свежие данные сервера, период применяем на клиенте
          cacheTransactions(transactions.map(normalizeTransaction).filter(Boolean));
          renderAnalytics(transactions);
        })
        .catch(() => refresh());
    };

    elements.analyticsPeriod.addEventListener("change", refresh);
    elements.analyticsDateFrom.addEventListener("input", refresh);
    elements.analyticsDateTo.addEventListener("input", refresh);

    document.querySelectorAll('input[name="analytics-type"]').forEach((radio) => {
      radio.addEventListener("change", refreshFromApi);
    });
  }

  // ---------- Инициализация и синхронизация между страницами ----------
  document.addEventListener("DOMContentLoaded", async () => {
    initUserBar();

    // Страница входа/регистрации работает независимо от данных
    if (initLoginPage()) return;

    initHomePage();
    initTransactionsPage();
    initAnalyticsPage();

    // file:// — офлайн-режим без авторизации, данные только в этом браузере
    if (!apiAvailable()) {
      renderAll();
      return;
    }

    const authenticated = await checkAuth();
    if (!authenticated) return;

    renderAll();
    syncFromApi();
  });

  // Возврат по кнопке «Назад» из bfcache — обновляем данные
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || isLoginPage()) return;
    renderAll();
    if (apiAvailable() && authReady) syncFromApi();
  });

  // Изменения данных в другой вкладке того же сайта
  window.addEventListener("storage", (event) => {
    if (isLoginPage()) return;
    if (event.key === STORAGE_KEY || event.key === null) renderAll();
  });
})();
