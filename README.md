# Salary Tracker

[🚀 Открыть приложение на Vercel](https://salary-tracker-pearl.vercel.app)

Личный финансовый трекер: три страницы (главная, транзакции, аналитика), страница входа/регистрации
и backend на Node.js. В качестве хранилища используется локальный SQLite или удалённая база Turso (libSQL).
Все суммы отображаются в узбекских сумах (`сум`). Данные каждого пользователя изолированы:
после входа доступны только его собственные операции.

## Запуск

Требуется Node.js версии 22.5 или новее.

```bash
npm install
npm start
```

Откройте http://localhost:3000 . Порт можно изменить переменной окружения `PORT`.

Без дополнительных настроек приложение работает с локальной базой `data/finance.db`
(путь переопределяется через `DB_PATH`). Переменные окружения читаются из `.env`,
если файл существует; шаблон — `.env.example`.

## Авторизация

Откройте http://localhost:3000/login.html и зарегистрируйтесь (email и пароль от 6 символов).
После входа все операции привязываются к вашему аккаунту и не видны другим пользователям.

- Сессия хранится в `HttpOnly`-куке `finance_session` (срок — 30 дней), токен в базу не попадает:
  сохраняется только его SHA-256 хэш.
- Пароли хэшируются через `scrypt` с уникальной солью.
- Проверка пользователя выполняется на сервере для каждого запроса к `/api/transactions`
  и `/api/analytics`; без действующей сессии API отдаёт `401`.
- При смене аккаунта локальный кэш в браузере очищается.
- Исторические операции, созданные до появления авторизации, при первой регистрации
  привязываются к первому пользователю.

## Turso

1. Создайте базу и получите учётные данные:

   ```bash
   turso db create salary-tracker
   turso db show salary-tracker --url
   turso db tokens create salary-tracker
   ```

2. Скопируйте `.env.example` в `.env` и заполните:

   ```env
   TURSO_DATABASE_URL=libsql://ваша-база-ваша-организация.turso.io
   TURSO_AUTH_TOKEN=ваш_токен
   ```

3. Примените схему (при желании — сервер делает это автоматически при старте):

   ```bash
   npm run db:init
   ```

4. Запустите приложение:

   ```bash
   npm start
   ```

Если `TURSO_DATABASE_URL` задан, все запросы идут в Turso. Если переменная пуста —
используется локальный SQLite. Файл `.env` не коммитится (см. `.gitignore`).

Схема лежит в `migrations/001_create_transactions.sql` и `migrations/002_auth.sql`,
идемпотентна (`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`) и применяется
автоматически при старте сервера или первом запросе к API.

## Публикация на Vercel

Проект готов к деплою как статический сайт + serverless API:

- статические страницы (`index.html`, `transactions.html`, `analytics.html`, `login.html`, `style.css`, `script.js`) Vercel отдаёт напрямую;
- все запросы `/api/*` перенаправляются в `api/index.js` через `vercel.json`;
- `server.js` остаётся только для локальной разработки (`npm start`).

Шаги:

1. Импортируйте репозиторий GitHub в Vercel.
2. Framework Preset выберите **Other**, Build Command и Output Directory оставьте пустыми.
3. В **Environment Variables** добавьте те же значения, что и в `.env`:
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`
4. Нажмите **Deploy**.

`PORT` на Vercel задавать не нужно. Схема базы применяется автоматически при первом запросе к API;
при желании её можно применить заранее через `npm run db:init` локально.

Для проверки перед деплоем можно запустить Vercel локально:

```bash
npx vercel dev
```

## API

| Метод | Маршрут | Описание |
|-------|---------|----------|
| `POST` | `/api/auth/register` | Регистрация (`email`, `password`), создаёт сессию |
| `POST` | `/api/auth/login` | Вход (`email`, `password`), создаёт сессию |
| `POST` | `/api/auth/logout` | Выход, удаляет сессию |
| `GET` | `/api/auth/me` | Текущий пользователь или `null` |
| `GET` | `/api/transactions` | Список операций с фильтрами и сводкой (`transactions`, `stats`) |
| `POST` | `/api/transactions` | Создать операцию |
| `DELETE` | `/api/transactions/:id` | Удалить операцию |
| `DELETE` | `/api/transactions` | Очистить все операции |
| `GET` | `/api/analytics` | Сводка, суммы по категориям и месяцам |

Все маршруты, кроме `/api/auth/*`, требуют авторизации и работают только с данными текущего пользователя.

Фильтры передаются в query-параметрах: `type`, `category`, `dateFrom`, `dateTo`, `search`, `minAmount`, `maxAmount`, `sort`.

Пример операции:

```json
{
  "id": 1734500000000,
  "type": "expense",
  "category": "Продукты",
  "amount": 1500.5,
  "date": "2026-12-17",
  "note": "Покупка на неделю"
}
```
