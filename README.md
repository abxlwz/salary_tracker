# Salary Tracker

Личный финансовый трекер: три страницы (главная, транзакции, аналитика) + backend на Node.js с базой данных SQLite.

## Запуск

Требуется Node.js версии 22.5 или новее (используется встроенный модуль `node:sqlite`, внешние пакеты не нужны).

```bash
npm start
```

Откройте http://localhost:3000 . Порт можно изменить переменной окружения `PORT`.

## API

| Метод | Маршрут | Описание |
|-------|---------|----------|
| `GET` | `/api/transactions` | Список операций с фильтрами и сводкой (`transactions`, `stats`) |
| `POST` | `/api/transactions` | Создать операцию |
| `DELETE` | `/api/transactions/:id` | Удалить операцию |
| `DELETE` | `/api/transactions` | Очистить все операции |
| `GET` | `/api/analytics` | Сводка, суммы по категориям и месяцам |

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

База данных создаётся автоматически по пути `data/finance.db` (переопределяется через `DB_PATH`).
