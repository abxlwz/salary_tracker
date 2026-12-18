# 📋 Техническая спецификация (Spec): Личный финансовый трекер

> **Назначение:** Данная спецификация предназначена для передачи AI-ассистенту (OpenCode) с целью генерации полностью рабочего веб-приложения.
> **Стек:** HTML5 + CSS3 + Vanilla JavaScript (ES6+). Без фреймворков, без бэкенда, без внешних зависимостей.
> **Количество файлов:** Ровно 3 файла — `index.html`, `style.css`, `script.js`.

---

## 1. Обзор проекта

Создать одностраничное веб-приложение (SPA-подобное) для учета личных доходов и расходов. Все данные хранятся в `localStorage` браузера пользователя. Приложение должно работать офлайн после первой загрузки.

### 1.1. Ключевые принципы
- **Mobile-First:** дизайн начинается с мобильной версии, затем адаптируется под десктоп.
- **Один экран:** всё помещается на одной странице (дашборд + форма + список).
- **Мгновенная обратная связь:** любое действие сразу отражается на UI.
- **Приватность:** данные никогда не покидают устройство пользователя.

---

## 2. Структура файлов

```
project/
├── index.html      # Разметка и подключение скриптов
├── style.css       # Все стили, переменные, адаптивность
└── script.js       # Вся бизнес-логика, работа с DOM и localStorage
```

В `index.html` обязательно указать:
- `<!DOCTYPE html>`
- `<meta charset="UTF-8">`
- `<meta name="viewport" content="width=device-width, initial-scale=1.0">`
- `<title>Финансовый трекер</title>`
- Подключение `style.css` в `<head>`
- Подключение `script.js` перед закрывающим `</body>` с атрибутом `defer`

---

## 3. Модель данных

### 3.1. Ключ в localStorage
- Ключ: `finance_transactions`
- Значение: JSON-строка массива объектов.

### 3.2. Структура объекта транзакции
```json
{
  "id": 1734134400000,
  "type": "expense",
  "category": "Продукты",
  "amount": 1500.50,
  "date": "2026-12-14",
  "note": "Покупка на неделю"
}
```

**Поля:**

| Поле | Тип | Описание |
|---|---|---|
| `id` | number | Уникальный идентификатор. Генерировать через `Date.now()`. |
| `type` | string | `"income"` или `"expense"`. |
| `category` | string | Название категории из предопределенного списка. |
| `amount` | number | Положительное число (целое или с дробной частью до 2 знаков). |
| `date` | string | Формат `YYYY-MM-DD`. |
| `note` | string | Может быть пустой строкой. |

### 3.3. Предопределенные категории

**Для расходов (`type === "expense"`):**
```javascript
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
```

**Для доходов (`type === "income"`):**
```javascript
const INCOME_CATEGORIES = [
  { name: "Зарплата", emoji: "💼" },
  { name: "Подработка", emoji: "🛠️" },
  { name: "Премия", emoji: "🎁" },
  { name: "Подарок", emoji: "💝" },
  { name: "Инвестиции", emoji: "📈" },
  { name: "Другое", emoji: "📦" }
];
```

---

## 4. Требования к `index.html`

### 4.1. Семантическая структура
```html
<body>
  <div class="app">
    <header class="header">
      <h1>💰 Мой бюджет</h1>
    </header>

    <section class="dashboard">
      <!-- 3 карточки: Баланс, Доходы, Расходы -->
    </section>

    <section class="form-section">
      <h2>Добавить операцию</h2>
      <form id="transaction-form">
        <!-- Поля формы -->
      </form>
    </section>

    <section class="history-section">
      <div class="history-header">
        <h2>История операций</h2>
        <button id="clear-all-btn" type="button">Очистить всё</button>
      </div>
      <ul id="transactions-list">
        <!-- Карточки транзакций рендерятся JS -->
      </ul>
      <p id="empty-state" class="hidden">Пока нет операций</p>
    </section>
  </div>
</body>
```

### 4.2. Форма добавления (`<form id="transaction-form">`)
Обязательные поля:
1. **Тип операции** — две radio-кнопки (segmented control):
   - `<input type="radio" name="type" value="expense" checked>` — Расход
   - `<input type="radio" name="type" value="income">` — Доход
2. **Категория** — `<select id="category-select">`. Опции подставляются JS в зависимости от выбранного типа.
3. **Сумма** — `<input type="number" id="amount-input" min="0.01" step="0.01" required>`.
4. **Дата** — `<input type="date" id="date-input" required>`. JS должен установить значение по умолчанию = сегодня (в формате `YYYY-MM-DD`).
5. **Комментарий** — `<input type="text" id="note-input" maxlength="100" placeholder="Необязательно">`.
6. **Кнопка отправки** — `<button type="submit">Добавить</button>`.

### 4.3. Дашборд
Три блока внутри `.dashboard`:
- `.stat-card.balance` — Баланс
- `.stat-card.income` — Всего доходов
- `.stat-card.expense` — Всего расходов

Каждый блок содержит:
- Заголовок (например, "Баланс")
- Значение (большим шрифтом)

### 4.4. Список транзакций
`<ul id="transactions-list">` — сюда JS рендерит `<li class="transaction-card">` для каждой записи.

Структура одной карточки:
```html
<li class="transaction-card" data-id="1734134400000">
  <div class="transaction-info">
    <span class="transaction-emoji">🛒</span>
    <div class="transaction-details">
      <div class="transaction-category">Продукты</div>
      <div class="transaction-meta">
        <span class="transaction-date">14.12.2026</span>
        <span class="transaction-note">Покупка на неделю</span>
      </div>
    </div>
  </div>
  <div class="transaction-right">
    <span class="transaction-amount">-1 500,50 ₽</span>
    <button class="delete-btn" type="button" aria-label="Удалить">🗑️</button>
  </div>
</li>
```

### 4.5. Состояния UI
- `.hidden { display: none; }` — для скрытия empty-state и т.п.
- Empty-state показывается, если список транзакций пуст.

---

## 5. Требования к `style.css`

### 5.1. CSS-переменные (`:root`)
```css
:root {
  --color-bg: #f5f7fa;
  --color-surface: #ffffff;
  --color-text: #1a1a1a;
  --color-text-muted: #6b7280;
  --color-income: #10b981;      /* зеленый */
  --color-expense: #ef4444;     /* красный */
  --color-balance: #3b82f6;     /* синий */
  --color-border: #e5e7eb;
  --color-primary: #3b82f6;
  --color-primary-hover: #2563eb;
  --color-danger: #ef4444;
  --radius: 12px;
  --shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
```

### 5.2. Базовые стили
- `* { box-sizing: border-box; margin: 0; padding: 0; }`
- `body` — фон `var(--color-bg)`, шрифт `var(--font)`, цвет текста `var(--color-text)`.
- `.app` — `max-width: 720px`, `margin: 0 auto`, `padding: 16px`.

### 5.3. Дашборд
- `.dashboard` — `display: grid`, `grid-template-columns: 1fr` (мобилка), на десктопе `repeat(3, 1fr)`, `gap: 12px`.
- `.stat-card` — фон `var(--color-surface)`, `border-radius: var(--radius)`, `padding: 16px`, `box-shadow: var(--shadow)`.
- Заголовок карточки — `font-size: 14px`, `color: var(--color-text-muted)`.
- Значение — `font-size: 24px`, `font-weight: 700`, цвет зависит от типа карточки (через классы `.balance`, `.income`, `.expense`).

### 5.4. Форма
- `.form-section` — фон `var(--color-surface)`, `border-radius: var(--radius)`, `padding: 20px`, `margin-bottom: 20px`.
- Поля формы — `display: flex`, `flex-direction: column`, `gap: 12px`.
- `<input>`, `<select>` — ширина 100%, `padding: 12px`, `border: 1px solid var(--color-border)`, `border-radius: 8px`, `font-size: 16px`.
- Radio-кнопки типа — стилизовать как segmented control (две кнопки в ряд, активная — с цветным фоном).
- Кнопка submit — фон `var(--color-primary)`, цвет белый, `padding: 14px`, `border-radius: 8px`, `font-weight: 600`, hover — `var(--color-primary-hover)`.

### 5.5. История
- `.history-header` — `display: flex`, `justify-content: space-between`, `align-items: center`, `margin-bottom: 12px`.
- Кнопка "Очистить всё" — маленький размер, цвет `var(--color-danger)`, прозрачный фон с рамкой.
- `#transactions-list` — `display: flex`, `flex-direction: column`, `gap: 8px`, `list-style: none`.

### 5.6. Карточка транзакции
- `.transaction-card` — фон `var(--color-surface)`, `border-radius: var(--radius)`, `padding: 14px`, `display: flex`, `justify-content: space-between`, `align-items: center`, `box-shadow: var(--shadow)`.
- `.transaction-info` — `display: flex`, `align-items: center`, `gap: 12px`.
- `.transaction-emoji` — `font-size: 28px`.
- `.transaction-category` — `font-weight: 600`.
- `.transaction-meta` — `font-size: 13px`, `color: var(--color-text-muted)`.
- `.transaction-amount` — `font-weight: 700`, `font-size: 16px`.
- Карточки доходов получают класс `.income` (цвет суммы `var(--color-income)`), расходов — `.expense` (`var(--color-expense)`).
- `.delete-btn` — прозрачный фон, без рамки, курсор pointer, opacity 0.6, при hover — opacity 1.

### 5.7. Адаптивность
- Breakpoint: `@media (min-width: 640px)` — дашборд в 3 колонки, увеличение padding.
- Breakpoint: `@media (min-width: 1024px)` — можно увеличить max-width до 900px.

### 5.8. Анимации
- Появление новой карточки — `@keyframes slideIn` (opacity 0→1, translateY -10px→0), длительность 0.3s.
- Hover на карточке — легкое поднятие `transform: translateY(-2px)`.

---

## 6. Требования к `script.js`

### 6.1. Архитектура
Использовать модульный подход через IIFE или просто набор функций. Глобальные переменные минимизировать.

### 6.2. Константы
```javascript
const STORAGE_KEY = "finance_transactions";
const EXPENSE_CATEGORIES = [ /* см. п. 3.3 */ ];
const INCOME_CATEGORIES = [ /* см. п. 3.3 */ ];
```

### 6.3. Функции работы с данными

#### `loadTransactions()`
- Читает `localStorage.getItem(STORAGE_KEY)`.
- Если null или ошибка парсинга — возвращает `[]`.
- Возвращает массив объектов.

#### `saveTransactions(transactions)`
- `localStorage.setItem(STORAGE_KEY, JSON.stringify(transactions))`.

#### `addTransaction(data)`
- Принимает объект `{ type, category, amount, date, note }`.
- Генерирует `id: Date.now()`.
- Добавляет в начало массива (через `unshift`).
- Сохраняет в localStorage.
- Вызывает `renderAll()`.

#### `deleteTransaction(id)`
- Фильтрует массив, исключая элемент с указанным id.
- Сохраняет в localStorage.
- Вызывает `renderAll()`.

#### `clearAllTransactions()`
- `localStorage.removeItem(STORAGE_KEY)`.
- Вызывает `renderAll()`.

### 6.4. Функции расчета

#### `calculateStats(transactions)`
Возвращает объект:
```javascript
{
  totalIncome: number,   // сумма всех amount где type === "income"
  totalExpense: number,  // сумма всех amount где type === "expense"
  balance: number        // totalIncome - totalExpense
}
```
Все суммы округлять до 2 знаков через `Math.round(value * 100) / 100`.

### 6.5. Функции форматирования

#### `formatAmount(amount, type)`
- Принимает число и тип.
- Возвращает строку вида `+1 500,50 ₽` или `-1 500,50 ₽`.
- Разделитель тысяч — пробел (неразрывный `\u00A0`).
- Десятичный разделитель — запятая.
- Валюта — символ `₽`.

#### `formatDate(dateString)`
- Принимает `"2026-12-14"`.
- Возвращает `"14.12.2026"` (DD.MM.YYYY).

#### `getTodayString()`
- Возвращает сегодняшнюю дату в формате `YYYY-MM-DD` для значения поля `<input type="date">`.

### 6.6. Функции рендеринга

#### `renderDashboard(transactions)`
- Вызывает `calculateStats`.
- Обновляет текст в трех карточках дашборда.
- Применяет класс `.positive` или `.negative` к балансу (если < 0 — красный).

#### `renderCategoryOptions(type)`
- Очищает `<select id="category-select">`.
- В зависимости от `type` ("income" или "expense") заполняет опциями из соответствующего массива.
- Формат: `<option value="Продукты">🛒 Продукты</option>`.

#### `renderTransactionsList(transactions)`
- Сортирует массив по дате (новые сверху). При одинаковой дате — по id (новые сверху).
- Очищает `#transactions-list`.
- Для каждой транзакции создает `<li>` по шаблону из п. 4.4.
- Если список пуст — показывает `#empty-state`, иначе скрывает.

#### `renderAll()`
- Вызывает `loadTransactions()`.
- Вызывает `renderDashboard(transactions)`.
- Вызывает `renderTransactionsList(transactions)`.

### 6.7. Обработчики событий

#### При загрузке DOM (`DOMContentLoaded`)
1. Установить значение даты по умолчанию: `dateInput.value = getTodayString()`.
2. Вызвать `renderCategoryOptions("expense")` (т.к. expense выбран по умолчанию).
3. Вызвать `renderAll()`.

#### Смена типа операции (radio)
- Слушать `change` на radio-кнопках.
- Вызывать `renderCategoryOptions(selectedType)`.

#### Submit формы
- `e.preventDefault()`.
- Собрать данные из полей.
- Валидация:
  - `amount > 0` — иначе показать alert или inline-ошибку.
  - `category` не пустой.
  - `date` не пустая.
- Вызвать `addTransaction(data)`.
- Сбросить форму (кроме типа и даты — их оставить).

#### Клик по кнопке удаления
- Делегирование событий на `#transactions-list`.
- Проверка `e.target.closest(".delete-btn")`.
- Получить `id` из `data-id` родительской карточки.
- Подтверждение через `confirm("Удалить операцию?")`.
- Вызвать `deleteTransaction(id)`.

#### Клик "Очистить всё"
- `confirm("Удалить ВСЕ операции? Это действие нельзя отменить.")`.
- Если да — `clearAllTransactions()`.

### 6.8. Обработка edge cases
- Если `localStorage` недоступен (режим инкогнито в некоторых браузерах) — обернуть вызовы в `try/catch`, показать предупреждение пользователю.
- Если сумма введена с более чем 2 знаками после запятой — округлить при сохранении.
- Если пользователь ввел сумму через запятую (`1500,50`) — заменить запятую на точку перед `parseFloat`.
- Защита от XSS: при вставке `note` в DOM использовать `textContent`, а не `innerHTML`.

---

## 7. Критерии приемки (Acceptance Criteria)

- [ ] Приложение открывается в браузере без ошибок в консоли.
- [ ] При первом запуске дашборд показывает нули, список пуст, отображается empty-state.
- [ ] Можно добавить операцию "Расход → Продукты → 1500.50 → сегодня → комментарий".
- [ ] После добавления баланс становится `-1500.50`, расходы `1500.50`, доходы `0`.
- [ ] Карточка появляется в начале списка с правильными данными.
- [ ] При переключении на "Доход" список категорий меняется на доходные.
- [ ] Можно добавить операцию "Доход → Зарплата → 50000".
- [ ] Баланс пересчитывается корректно.
- [ ] Кнопка удаления удаляет конкретную запись, остальные остаются.
- [ ] Кнопка "Очистить всё" удаляет все записи после подтверждения.
- [ ] После перезагрузки страницы все данные восстанавливаются из localStorage.
- [ ] На мобильном экране форма и карточки выглядят корректно, ничего не вылезает за границы.
- [ ] На десктопе дашборд отображается в 3 колонки.
- [ ] Нельзя добавить транзакцию с суммой 0 или отрицательной.
- [ ] В комментариях не выполняется JavaScript (защита от XSS).

---

## 8. Дополнительные указания для AI-кодера

1. **Не использовать** внешние библиотеки (jQuery, Lodash, иконки из CDN).
2. **Не использовать** CSS-фреймворки (Bootstrap, Tailwind).
3. Весь CSS — в одном файле `style.css`, весь JS — в одном файле `script.js`.
4. Код должен быть чистым, с комментариями на русском языке для ключевых блоков.
5. Использовать современные возможности ES6+: `const/let`, стрелочные функции, template literals, деструктуризация, `Array.prototype` методы.
6. Имена функций и переменных — на английском, комментарии — на русском.
7. Код должен быть готов к копипасту: достаточно создать 3 файла, вставить содержимое и открыть `index.html` в браузере.

---

## 9. Финальный чек-лист файлов

### `index.html` должен содержать:
- DOCTYPE, meta-теги, viewport
- Подключение style.css и script.js
- Семантическую разметку: header, dashboard, form, history
- Все необходимые id и классы для JS и CSS

### `style.css` должен содержать:
- CSS-переменные в :root
- Сброс стилей
- Стили для всех компонентов (dashboard, form, cards, buttons)
- Адаптивные media-queries
- Анимации появления карточек

### `script.js` должен содержать:
- Константы (категории, ключ localStorage)
- Функции работы с данными (load, save, add, delete, clear)
- Функции расчета (calculateStats)
- Функции форматирования (amount, date)
- Функции рендеринга (dashboard, list, category options)
- Обработчики событий (submit, change, click)
- Инициализация при DOMContentLoaded