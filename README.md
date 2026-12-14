# Турнир на ставках

[![CI](https://github.com/Nps-rf/bet-tournament/actions/workflows/ci.yml/badge.svg)](https://github.com/Nps-rf/bet-tournament/actions/workflows/ci.yml)

NestJS принимает расчёты и отмены ставок из RabbitMQ. PostgreSQL хранит вклад каждой ставки и общий результат игрока. Один запрос `GET /leaderboard` возвращает топ-100 и место игрока из `X-Player-Id`, даже если он за пределами сотни.

**`winAmount` уже содержит чистый выигрыш.** Например, при ставке 100 USD и чистом выигрыше 10 USD игрок получает 10 очков. Дробные остатки по умолчанию накапливаются.

[Правила и альтернативы](DECISIONS.md) · [Инструкции для разработки](AGENTS.md) · [Замеры SQL](DECISIONS.md#замеры-sql)

## Быстрый запуск

Достаточно Docker с Compose v2 или новее. Для локального стенда в Compose заданы тестовые учётные данные. Порты `3000`, `5432` и `5672` привязаны к `127.0.0.1`. Первый запуск собирает образ, создаёт таблицы и настраивает очереди.

```bash
git clone https://github.com/Nps-rf/bet-tournament.git
cd bet-tournament
docker compose up --build -d --wait
docker compose run --rm producer demo
curl -fsS -H 'X-Player-Id: alice' http://localhost:3000/leaderboard
```

На пустом стенде после обработки десяти сообщений ожидается такой ответ.

```json
{
  "top": [
    { "playerId": "alice", "points": 16, "position": 1 },
    { "playerId": "bob", "points": 1, "position": 2 }
  ],
  "me": { "playerId": "alice", "points": 16, "position": 1 }
}
```

Alice выиграла 15, 0,70 и 0,70 USD. Из 16,40 USD получилось 16 очков. Bob выиграл 1 USD и 15 EUR. Валютную ставку продюсер отправляет дважды, дважды отменяет и присылает ещё раз после отмены. У Bob остаётся 1 очко. У Charlie нулевой выигрыш.

Подтверждение продюсера означает, что RabbitMQ принял публикации. Если обработка ещё идёт, повторите HTTP-запрос. Повторный запуск `demo` использует те же идентификаторы и даты, результат сохраняется.

## Сценарии проверки

### Начислить и отменить выигрыш

```bash
docker compose run --rm producer settled --bet-id bet-001 --player-id alice \
  --stake 100 --win-amount 10 --currency EUR --settled-at 2026-01-11T12:00:00Z

curl -fsS -H 'X-Player-Id: alice' http://localhost:3000/leaderboard

docker compose run --rm producer rollback --bet-id bet-001
```

При курсе 1,15 к 16,40 USD прибавится 11,50 USD. Результат Alice вырастет до 27 очков, после отмены вернётся к 16. Для проверки дубликата сохраните тот же `--settled-at`. Без этого аргумента CLI подставляет текущее время.

### Проверить границу сотни

Для независимого опыта можно остановить первый стенд командой `docker compose down` и запустить второй с отдельными томами.

```bash
docker compose -p tournament-ties up -d --wait
docker compose -p tournament-ties run --rm producer ties
curl -fsS -H 'X-Player-Id: p101' http://localhost:3000/leaderboard
```

У 102 игроков на стенде `ties` места `p100` и `p101` разделены по идентификатору при равном результате. По умолчанию `p101` видит 101-е место в `me`. Переключите правила и повторите запрос на тех же данных.

```bash
RANKING_MODE=competition_with_ties docker compose -p tournament-ties up -d --wait app
curl -fsS -H 'X-Player-Id: p101' http://localhost:3000/leaderboard
docker compose -p tournament-ties down
docker compose up -d --wait
```

Оба игрока займут 100-е место, список расширится до 101 записи. Последующий запуск основного стенда вернёт исходные данные.

### Другие команды продюсера

```bash
docker compose run --rm producer early-rollback
docker compose run --rm producer unknown-currency
docker compose run --rm producer generate --players 1000 --bets 10000 --seed 42
```

- `early-rollback` отправляет отмену до расчёта. Игрок `early` останется без очков.
- `unknown-currency` отправляет выигрыш в `ZZZ`. При стандартном конфиге сообщение попадёт в `tournament.bets.dlq`.
- `generate` использует воспроизводимую последовательность ставок. Для новой партии поменяйте `--seed`. Параметр `--players` задаёт размер пула игроков.

## Контракты

### RabbitMQ

```mermaid
flowchart LR
    P[Продюсер] --> X[Exchange bets]
    X -->|bet.settled / bet.rollback| Q[tournament.bets]
    Q --> C[NestJS consumer]
    C -->|Транзакция| B[(PostgreSQL)]
    C -->|Отклонение| D[tournament.bets.dlq]
    A[GET /leaderboard] -->|Один снимок| B
```

Используется прямой обменник `bets` типа `direct`. Тип события задаёт routing key. Тело представляет собой JSON в UTF-8 без обёртки.

Пример `bet.settled`

```json
{
  "betId": "bet-001",
  "playerId": "alice",
  "currency": "EUR",
  "stake": 100,
  "winAmount": 10,
  "settledAt": "2026-01-11T12:00:00Z"
}
```

| Поле        | Правило                                                                                |
| ----------- | -------------------------------------------------------------------------------------- |
| `betId`     | Глобально уникальный идентификатор ставки, до 128 печатных ASCII-символов без пробелов |
| `playerId`  | Идентификатор игрока с теми же ограничениями формата                                   |
| `currency`  | Три заглавные латинские буквы. Для новой ставки нужен курс                             |
| `stake`     | Размер исходной ставки в её валюте                                                     |
| `winAmount` | Чистый выигрыш. Для проигрыша или возврата передаётся ноль                             |
| `settledAt` | ISO 8601 с часовым поясом, до шести цифр в дробной части секунды                       |

Суммы принимаются как неотрицательные JSON-числа или десятичные строки без экспоненты, до 18 цифр до точки и 12 после. Для длинных чисел используйте строки, если отправитель округляет JSON-числа. Целочисленные идентификаторы также читаются в текстовом виде.

Для `bet.rollback` достаточно `{"betId":"bet-001"}`. Допускается полное тело события. Идентификатор владельца и сумма списания берутся из сохранённой ставки. После отмены расчёты с этим `betId` уже не дают очков.

### HTTP

| Запрос                                   | Результат                                                             |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `GET /leaderboard` с `X-Player-Id`       | `200`, массив `top` и объект `me`                                     |
| Игрок отсутствует или набрал ноль        | В `me` приходят `points: 0` и `position: null`                        |
| Заголовок отсутствует или некорректен    | `400`                                                                 |
| Временная потеря соединения с PostgreSQL | `503` вместо пустого рейтинга                                         |
| `GET /health`                            | `200` при доступной схеме PostgreSQL и активном consumer, иначе `503` |

Позиции начинаются с единицы. В `top` участвуют только игроки с положительными очками. Если запрошенный игрок входит в топ, запись в `me` совпадает с его строкой. Пустой турнир возвращает `top: []`.

## Настройка

Скопируйте `.env.example` в `.env`, если нужно изменить значения. Compose передаёт правила приложению при запуске. Чтобы перечитать их, выполните `docker compose up -d --wait app`.

| Параметр                       | По умолчанию                            | Назначение                                                            |
| ------------------------------ | --------------------------------------- | --------------------------------------------------------------------- |
| `EXCHANGE_RATES`               | `{"USD":"1","EUR":"1.15","GBP":"1.30"}` | Условные курсы в USD за единицу валюты. Все положительны, USD равен 1 |
| `SCORING_MODE`                 | `cumulative`                            | Правило начисления                                                    |
| `RANKING_MODE`                 | `ordinal`                               | Правило распределения мест                                            |
| `PREFETCH`                     | `16`                                    | Число неподтверждённых доставок на потребителя, от 1 до 256           |
| `PORT`                         | `3000`                                  | Внешний HTTP-порт                                                     |
| `POSTGRES_PORT`, `AMQP_PORT`   | `5432`, `5672`                          | Порты Compose на хосте                                                |
| `DATABASE_URL`, `RABBITMQ_URL` | См. `.env.example`                      | Адреса для запуска Node.js вне Compose                                |

| Начисление   | Две прибыли по 0,70 USD                |
| ------------ | -------------------------------------- |
| `cumulative` | 1 очко, округление вниз общей суммы    |
| `per_bet`    | 0 очков, округление вниз каждой ставки |
| `fractional` | 1,4 очка, точная сумма                 |

| Рейтинг                 | Места при 100, 90, 90, 80 очках | Размер топа                          |
| ----------------------- | ------------------------------- | ------------------------------------ |
| `ordinal`               | 1, 2, 3, 4                      | До 100                               |
| `competition`           | 1, 2, 2, 4                      | До 100                               |
| `competition_with_ties` | 1, 2, 2, 4                      | Включает всю группу на границе сотни |

Внутри равных результатов используется лексикографический порядок `playerId ASC`. Смена режима меняет представление всех накопленных результатов. Новый курс применяется только при первом успешном расчёте новой ставки.

## Диагностика

```bash
curl -fsS http://localhost:3000/health
docker compose logs --tail 50 app
docker compose exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged
docker compose exec -T postgres psql -U tournament < scripts/reconcile.sql
```

Последняя команда сравнивает два агрегата каждого игрока с активными ставками. При совпадении запрос возвращает ноль строк. Причины отклонения сообщений видны в логах consumer. Очередь ошибок сохраняет исходные сообщения для разбора.

`docker compose down` останавливает локальный стенд и сохраняет тома. Команда `docker compose down -v` удаляет данные только выбранного Compose-проекта. Используйте её для полного сброса тестового стенда.

## Разработка и тесты

Для запуска проверок нужны Node.js 24, npm и Docker. Интеграционные тесты создают собственные временные контейнеры.

```bash
npm ci
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test
```

Отдельно доступны `npm run test:unit`, `npm run test:integration` и `npm run test:e2e`. CI также запускает демонстрацию в Compose и проверяет результат через HTTP.

Для разработки вне контейнера приложения остановите Compose-сервис `app` и запустите только инфраструктуру. Следующие команды рассчитаны на стандартные порты.

```bash
docker compose stop app
docker compose up -d --wait postgres rabbitmq
export DATABASE_URL=postgresql://tournament:tournament@localhost:5432/tournament
export RABBITMQ_URL=amqp://tournament:tournament@localhost:5672
npm run migrate
npm run dev
```

Во втором терминале можно выполнить `npm run producer -- demo`. В терминале с заданным `DATABASE_URL` команда `npm run bench -- --plans` измеряет запрос лидерборда на временной таблице с 10 000 и 100 000 игроков.

## Границы решения

Один бессрочный турнир. Заголовок задаёт игрока для просмотра рейтинга и не подтверждает личность. Compose предназначен для локальной проверки. Для исправленных расчётов после отмены потребуется расширить контракт событий. Подробности и альтернативы собраны в [DECISIONS.md](DECISIONS.md).
