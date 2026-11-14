# Проверка контрагентов — план реализации

> Исполнение: в этой сессии, по задачам, с тестами (пользователь сказал «Да, делай»).

**Цель:** сводка о надёжности компании по ИНН из Checko — в карточках тендера, клиента,
найденной компании и в отдельном разделе; автоматически для взятого в работу.

**Архитектура:** модуль `apps/api/src/counterparty`: клиент Checko (fetch), чистая
функция сводки и итога, сервис с кэшем 30 дней и учётом запросов, фоновая задача
(setInterval) с бюджетом. Веб: общий компонент-панель + раздел `/counterparties`.

**Стек:** NestJS 11, Prisma 6, PostgreSQL, Next.js, Jest.

**Спек:** `docs/superpowers/specs/2026-11-15-counterparty-check-design.md`

## Глобальные ограничения

- Checko: `GET https://api.checko.ru/v2/<method>?key=…`; ответ `{data, meta:{status, message, today_request_count, balance}}`.
- Набор запросов: организация — `company`, `reliability`, `legal-cases` (`role=defendant&actual=true&sort=-date&limit=100`), `enforcements` (`sort=-date&limit=100`), `finances`; ИП — `entrepreneur`, `reliability`, `legal-cases`.
- Кэш 30 дней; `CHECKO_AUTO_DAILY_REQUESTS` по умолчанию 60; сутки — по МСК; повтор после ошибки не раньше 6 ч.
- Ключ (`CHECKO_API_KEY`) не попадает в БД, логи, ответы API, тексты ошибок.
- Ссылка Руспрофайла: `https://www.rusprofile.ru/search-advanced?query=<ИНН>` (проверено, первая строка — нужная компания).
- Права: `counterparty.view`, `counterparty.check`; owner, admin — оба; manager_head — оба; manager — `view`. Миграция вставляет их (и заодно `prospects.*`, которых нет в продакшене) через `ON CONFLICT DO NOTHING`.
- Статусы тендера без автопроверки: `found`, `lost`, `declined`, `not_held`, `missed`.
- Статусы найденной компании для автопроверки: `qualified`, `contact_approved`, `in_progress`.

## Внимание при проверке

1. ИНН с неверными контрольными цифрами — отказ до запроса, запрос не тратится.
2. Checko вернул `meta.status=error` (нет такой компании / лимит / неверный ключ) — проверка сохраняется с итогом `not_found` или `error`, автоматика не долбит повторно 6 ч.
3. Сбой одного из методов (например, `finances` пустой у новой компании) — сводка строится из остальных, недостающее помечено «нет данных», итог не «в порядке» по умолчанию из-за отсутствия данных.
4. Две одновременные проверки одного ИНН (кнопка + фон) — вторая берёт свежий кэш, не тратит запросы повторно (проверка кэша перед запросом; фон не пересекается сам с собой).
5. Ключ не задан — API отвечает понятной ошибкой, фон молчит, интерфейс пишет «Проверка не настроена».

---

### Задача 1: схема, миграция, права

**Файлы:** `prisma/schema.prisma`, `prisma/migrations/20261115000000_counterparty_checks/migration.sql`, `prisma/seed.ts`.

- enum `CounterpartyVerdict { ok, attention, risk, not_found, error }`.
- model `CounterpartyCheck` (`counterparty_checks`): `id`, `inn`, `ogrn?`, `name?`, `kind` (`company`|`entrepreneur`, String), `verdict`, `reasonsJson` (Json, массив строк), `summaryJson` (Json), `rawJson` (Json), `requestsUsed` Int, `trigger` String (`manual|tender|prospect|client`), `entityType?`, `entityId?` (Uuid), `error?`, `checkedAt` default now, `checkedById?` → User (SetNull). Индексы: `[inn, checkedAt]`, `[checkedAt]`, `[entityType, entityId]`.
- Tender: `customerInn String? @map("customer_inn")`, `customerInnCandidates Json? @map("customer_inn_candidates")`, `customerInnSearchedAt DateTime?`; индекс по `customerInn`.
- Миграция: сгенерировать `prisma migrate diff`, дописать вставку прав и `role_permissions` по кодам ролей.
- Проверка: `prisma validate`, `tsc`.

### Задача 2: ИНН и сводка (чистые функции)

**Файлы:** `src/common/inn.ts` (перенос `isValidInn` из `prospects/prospect-import.ts`, там — реэкспорт), `src/counterparty/counterparty-summary.ts`, `…/counterparty-summary.spec.ts`.

**Интерфейсы:**
- `type CheckoRaw = { company?, entrepreneur?, reliability?, legalCases?, enforcements?, finances? }` — `data` каждого метода или `undefined`.
- `type CounterpartySummary = { name, fullName?, ogrn?, kind, status, active: boolean, liquidation?, registeredAt?, region?, address?, okved?, employees?, taxDebt?, reliability?: {balance, nominal?, financial?, negative: string[], attention: string[], positive: string[]}, legalCases: {total, claimSum, last12Months, items: {number, date, court?, claim?, url?, plaintiff?}[]}, enforcements: {count, debtLeft, items: {number, date, subject?, debt?, left?}[]}, finances?: {year, revenue?, profit?}[], flags: string[] }` (items — до 10).
- `buildSummary(inn: string, raw: CheckoRaw): CounterpartySummary`
- `verdictOf(s: CounterpartySummary): { verdict: 'ok'|'attention'|'risk'; reasons: string[] }`

Правила итога: **риск** — не действует / ликвидация / банкротство (ЕФРСБ), недостоверность (адрес, руководитель, учредитель), дисквалифицированные лица, реестр недобросовестных поставщиков, санкции, `Номинальность.Уровень=3`, `ФинРиски.Уровень>=4`, остаток долга у приставов ≥ 100 000 ₽. **Внимание** — арбитраж ответчиком за 12 мес, младше 1 года, массовый адрес / руководитель / учредитель, налоговая недоимка > 0, `Номинальность=2`, `ФинРиски=3`, исполнительные производства есть, нет данных о надёжности. Иначе **в порядке**.

Тесты: ликвидированная → risk с причиной; чистая → ok; ответчик за 12 мес → attention; долг приставам 150 000 → risk; ИП без `enforcements` → не падает; выручка/прибыль берутся из строк 2110/2400 последних 3 лет.

### Задача 3: клиент Checko и сервис

**Файлы:** `src/counterparty/checko.client.ts`, `counterparty.service.ts`, `counterparty.service.spec.ts`, `counterparty.module.ts`, регистрация в `app.module.ts`.

- `CheckoClient.isConfigured(): boolean`; `CheckoClient.get(method: string, params: Record<string,string>): Promise<{ ok: boolean; data?: unknown; message?: string; requests: number }>` — таймаут 20 с; `requests` = 1 при HTTP 200 и `meta.status=ok`, иначе 0; текст ошибки без ключа.
- `CounterpartyService.check(inn, opts: { trigger; entityType?; entityId?; actorId?; force? }): Promise<CounterpartyCheck>` — ИНН невалиден → `BadRequestException`; не настроено → `ServiceUnavailableException('Проверка контрагентов не настроена')`; свежая (≤30 дн, verdict не error) и не force → её; иначе запросы, сводка, итог, сохранение, аудит `counterparty.check`.
- `latest(inn)`, `list({search?, verdict?, take?, skip?})`, `search(query): Promise<Candidate[]>` (`by=name&obj=org&active=true&limit=10`; `Candidate = {inn, ogrn, name, region?, address?, status?}`), `requestsToday(trigger?: 'auto'|'all'): Promise<number>` (сумма `requestsUsed` с полуночи МСК; auto = trigger ≠ manual).
- Тесты (Prisma и клиент замоканы): кэш не тратит запросы; force тратит; неверный ИНН не зовёт клиента; ошибка `company` («не найдена») → verdict `not_found`; ключ не попадает в сохранённый `error`.

### Задача 4: фоновая проверка

**Файлы:** `src/counterparty/counterparty.scheduler.ts`, `…scheduler.spec.ts`.

- `CounterpartyScheduler implements OnModuleInit, OnModuleDestroy`; интервал 10 мин (не в тестах: `NODE_ENV==='test'` → не стартует); первый запуск через 2 мин после старта.
- `runOnce(): Promise<{checked: number; searched: number}>` — если не настроено или бюджет (`requestsToday('auto') + 5 > limit`) исчерпан — ничего; порция ≤ 5 проверок: тендеры в работе с `customerInn` без свежей проверки (сначала недавно взятые), найденные компании в нужных статусах с `inn`, клиенты `company`/`individual_entrepreneur`? (сверить enum ClientType) с `inn`, созданные после `COUNTERPARTY_AUTO_SINCE` (дата выкатки, по умолчанию время первого запуска модуля, хранится не нужно — берём дату миграции 2026-11-15). Тендеры в работе без `customerInn`, с `customerName` ≥ 4 символов и без `customerInnSearchedAt` — `search`, кандидаты (≤5) в `customerInnCandidates`, `customerInnSearchedAt=now` (1 запрос, до 3 за запуск).
- Свежесть: нет проверки по ИНН моложе 30 дн и нет ошибки моложе 6 ч.
- Флаг «идёт запуск» — без пересечений.
- Тесты: бюджет исчерпан → 0 запросов; тендер в статусе found не берётся; поиск кандидатов заполняет поле.

### Задача 5: API

**Файлы:** `src/counterparty/counterparty.controller.ts`, `dto/*.ts`; `src/tenders/tenders.controller.ts` + `tenders.service.ts` (+ spec).

- `GET /counterparty/status` (view) → `{configured, requestsToday, autoRequestsToday, autoDailyLimit}`.
- `GET /counterparty/checks?search&verdict&take&skip` (view), `GET /counterparty/checks/latest?inn=` (view, 404 → `null`), `GET /counterparty/checks/:id` (view).
- `POST /counterparty/check {inn, force?, entityType?, entityId?}` (check) → проверка; к ответу — `client: {id,name} | null` (клиент CRM с этим ИНН).
- `GET /counterparty/search?query=` (check).
- `POST /tenders/:id/customer-inn {inn}` (tenders.update) — валидирует ИНН, пишет `customerInn`, аудит; тендер-ответы отдают `customerInn`, `customerInnCandidates`.
- Приём тендеров понимает `customer_inn` (только заполняет пустое).

### Задача 6: веб

**Файлы:** `apps/web/src/lib/api.ts`, `lib/counterparty.ts`, `components/counterparty-panel.tsx`, `app/counterparties/page.tsx`, `components/app-shell.tsx`, карточки `tenders/[id]`, `clients/[id]`, `prospects/[id]`, `globals.css` при необходимости.

- `CounterpartyPanel({ inn, entityType, entityId, candidates?, onInnChosen? })`: загружает `latest`, показывает итог (цвет), причины, статус, надёжность, суды (до 10, ссылки на КАД), приставы, финансы, дату; кнопки «Проверить»/«Обновить» (при праве check), «Открыть в Руспрофайле» (новая вкладка). Без ИНН у тендера: кандидаты с кнопкой «Это заказчик» и поле ручного ввода ИНН.
- Раздел «Проверка контрагентов»: поле ИНН/название → проверка или список кандидатов; последние проверки; ссылка на клиента CRM; строка о расходе запросов за сегодня.
- Проверка: `tsc`, `eslint`, `next build`.

### Задача 7: документация и финальная проверка

- `docs/COUNTERPARTY_CHECK.md` (настройка ключа, бюджет, правила итога), строка в спеке «Статус: реализовано».
- Все тесты API, `tsc`, `eslint`, `nest build`, `next build`; коммит.
