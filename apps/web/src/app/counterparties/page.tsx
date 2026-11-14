'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../components/app-shell';
import { CheckReport } from '../../components/counterparty-panel';
import {
  ApiError,
  fetchCounterpartyChecks,
  fetchCounterpartyStatus,
  runCounterpartyCheck,
  searchCounterparties,
  type CounterpartyCandidate,
  type CounterpartyCheck,
  type CounterpartyCheckResult,
  type CounterpartyStatus
} from '../../lib/api';
import {
  canRunChecks,
  isInnLike,
  rusprofileUrl,
  triggerLabels,
  verdictClass,
  verdictLabels
} from '../../lib/counterparty';
import { formatDateTime } from '../../lib/tenders';

export default function CounterpartiesPage() {
  const [status, setStatus] = useState<CounterpartyStatus | null>(null);
  const [checks, setChecks] = useState<CounterpartyCheck[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<CounterpartyCandidate[] | null>(null);
  const [current, setCurrent] = useState<CounterpartyCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [allowed, setAllowed] = useState(false);

  const loadChecks = useCallback(() => {
    fetchCounterpartyChecks({ take: 50 })
      .then((page) => {
        setChecks(page.items);
        setTotal(page.total);
      })
      .catch((caught) => {
        setError(
          caught instanceof ApiError && caught.status === 403
            ? 'Недостаточно прав для раздела «Проверка контрагентов»'
            : 'Не удалось загрузить проверки'
        );
      });
    fetchCounterpartyStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    setAllowed(canRunChecks());
    loadChecks();
  }, [loadChecks]);

  async function check(inn: string, force = false) {
    setIsBusy(true);
    setError(null);

    try {
      setCurrent(await runCounterpartyCheck({ inn: inn.replace(/\s/g, ''), force }));
      setCandidates(null);
      loadChecks();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Проверка не выполнена');
    } finally {
      setIsBusy(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = query.trim();

    if (!value) {
      return;
    }

    if (isInnLike(value)) {
      await check(value);
      return;
    }

    setIsBusy(true);
    setError(null);
    setCurrent(null);

    try {
      setCandidates(await searchCounterparties(value));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Поиск не выполнен');
    } finally {
      setIsBusy(false);
    }
  }

  const currentCheck = current?.check;

  return (
    <AppShell>
      <div className="content-band">
        <section className="table-surface">
          <div className="table-header">
            <div>
              <h2>Проверка контрагентов</h2>
              <span>
                {status
                  ? status.configured
                    ? `Запросов сегодня: ${status.requestsToday} (автоматически ${status.autoRequestsToday} из ${status.autoDailyLimit})` +
                      (status.checko.todayRequestCount !== undefined
                        ? ` · по данным Checko: ${status.checko.todayRequestCount}`
                        : '') +
                      (status.checko.balance !== undefined ? ` · баланс ${status.checko.balance} ₽` : '')
                    : 'Проверка не настроена: нужен ключ API Checko'
                  : 'Новые клиенты, поставщики, заказчики — сводка по ИНН'}
              </span>
            </div>
          </div>

          {allowed ? (
            <form className="filter-grid" onSubmit={(event) => void submit(event)}>
              <label className="wide-field">
                ИНН или название компании
                <input
                  placeholder="7707083893 или ООО Ромашка"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button className="primary-button filter-button" disabled={isBusy || !query.trim()} type="submit">
                {isBusy ? 'Подождите…' : isInnLike(query) ? 'Проверить' : 'Найти'}
              </button>
            </form>
          ) : (
            <p className="muted-text">Запуск проверок доступен собственнику, администратору и руководителю.</p>
          )}

          {error ? <p className="form-error">{error}</p> : null}

          {candidates ? (
            <div className="detail-list">
              {candidates.length === 0 ? <p className="muted-text">Ничего не найдено. Попробуйте ИНН.</p> : null}
              {candidates.map((candidate) => (
                <div className="detail-row" key={candidate.inn}>
                  <strong>{candidate.name}</strong>
                  <span>
                    ИНН {candidate.inn}
                    {candidate.region ? ` · регион ${candidate.region}` : ''}
                    {candidate.status ? ` · ${candidate.status}` : ''}
                  </span>
                  {candidate.address ? <small>{candidate.address}</small> : null}
                  <div className="form-actions">
                    <button
                      className="secondary-button"
                      disabled={isBusy}
                      type="button"
                      onClick={() => void check(candidate.inn)}
                    >
                      Проверить
                    </button>
                    <a
                      className="table-link"
                      href={rusprofileUrl(candidate.inn)}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      Открыть в Руспрофайле
                    </a>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {currentCheck ? (
            <div className="entity-form">
              <h3>{currentCheck.name ?? `ИНН ${currentCheck.inn}`}</h3>
              <CheckReport check={currentCheck} />
              {current?.client ? (
                <p>
                  Клиент в CRM:{' '}
                  <Link className="table-link" href={`/clients/${current.client.id}`}>
                    {current.client.name}
                  </Link>
                </p>
              ) : null}
              <div className="form-actions">
                {allowed ? (
                  <button
                    className="primary-button"
                    disabled={isBusy}
                    type="button"
                    onClick={() => void check(currentCheck.inn, true)}
                  >
                    Обновить проверку
                  </button>
                ) : null}
                <a
                  className="secondary-button"
                  href={rusprofileUrl(currentCheck.inn)}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Открыть в Руспрофайле
                </a>
              </div>
            </div>
          ) : null}
        </section>

        <section className="table-surface">
          <div className="table-header">
            <div>
              <h2>Последние проверки</h2>
              <span>
                Показано {checks.length} из {total}
              </span>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Дата</th>
                  <th>Компания</th>
                  <th>Итог</th>
                  <th>Как запущена</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((item) => (
                  <tr key={item.id}>
                    <td>{formatDateTime(item.checkedAt)}</td>
                    <td>
                      <button
                        className="link-button"
                        type="button"
                        onClick={() => {
                          setCandidates(null);
                          setCurrent({ check: item, client: null });
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                      >
                        {item.name ?? item.inn}
                      </button>
                      <span className="table-meta">ИНН {item.inn}</span>
                    </td>
                    <td>
                      <span className={verdictClass(item.verdict)}>{verdictLabels[item.verdict]}</span>
                    </td>
                    <td>
                      {triggerLabels[item.trigger] ?? item.trigger}
                      {item.checkedBy ? <span className="table-meta">{item.checkedBy.fullName}</span> : null}
                    </td>
                  </tr>
                ))}
                {checks.length === 0 && !error ? (
                  <tr>
                    <td colSpan={4}>Проверок пока не было.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
