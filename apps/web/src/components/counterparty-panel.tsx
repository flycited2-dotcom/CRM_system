'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  fetchLatestCounterpartyCheck,
  runCounterpartyCheck,
  type CounterpartyCandidate,
  type CounterpartyCheck,
  type CounterpartyCheckResult
} from '../lib/api';
import {
  canRunChecks,
  isInnLike,
  rubles,
  rusprofileUrl,
  triggerLabels,
  verdictClass,
  verdictLabels
} from '../lib/counterparty';
import { formatDateTime } from '../lib/tenders';

function formatDate(value?: string) {
  return value ? new Date(value).toLocaleDateString('ru-RU') : '—';
}

/** What a stored check found, in the same layout everywhere. */
export function CheckReport({ check }: { check: CounterpartyCheck }) {
  const summary = check.summaryJson;
  const reliability = summary?.reliability;

  return (
    <div className="detail-list">
      <div className="detail-row">
        <strong>Итог</strong>
        <span>
          <span className={verdictClass(check.verdict)}>{verdictLabels[check.verdict]}</span>
        </span>
        {check.reasonsJson.length > 0 ? (
          <ul className="reason-list">
            {check.reasonsJson.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {check.error ? <small className="warn-text">{check.error}</small> : null}
        <small>
          Проверено {formatDateTime(check.checkedAt)} · {triggerLabels[check.trigger] ?? check.trigger}
          {check.checkedBy ? ` · ${check.checkedBy.fullName}` : ''}
        </small>
      </div>

      {summary ? (
        <>
          <div className="detail-row">
            <strong>{summary.kind === 'entrepreneur' ? 'Предприниматель' : 'Компания'}</strong>
            <span>{summary.fullName ?? summary.name}</span>
            <span>
              ИНН {summary.inn}
              {summary.ogrn ? ` · ${summary.kind === 'entrepreneur' ? 'ОГРНИП' : 'ОГРН'} ${summary.ogrn}` : ''}
            </span>
            <span>
              {summary.status ?? 'Статус неизвестен'}
              {summary.liquidation?.date ? ` с ${formatDate(summary.liquidation.date)}` : ''}
              {summary.liquidation?.reason ? ` (${summary.liquidation.reason})` : ''}
            </span>
            <small>
              {[
                summary.registeredAt ? `зарегистрирована ${formatDate(summary.registeredAt)}` : null,
                summary.region,
                summary.employees !== undefined ? `сотрудников: ${summary.employees}` : null
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
            {summary.address ? <small>{summary.address}</small> : null}
            {summary.okved ? <small>{summary.okved}</small> : null}
          </div>

          <div className="detail-row">
            <strong>Надёжность</strong>
            {reliability ? (
              <>
                {reliability.balance ? (
                  <span>
                    Положительных факторов {reliability.balance.positive}%, требуют внимания{' '}
                    {reliability.balance.attention}%, негативных {reliability.balance.negative}%
                  </span>
                ) : null}
                {reliability.nominal?.text ? <span>Номинальность: {reliability.nominal.text}</span> : null}
                {reliability.financial?.text ? <span>Финансовые риски: {reliability.financial.text}</span> : null}
                {reliability.negative.length > 0 ? (
                  <ul className="reason-list">
                    {reliability.negative.map((factor) => (
                      <li key={factor}>{factor}</li>
                    ))}
                  </ul>
                ) : null}
                {reliability.attention.length > 0 ? <small>Внимание: {reliability.attention.join('; ')}</small> : null}
              </>
            ) : (
              <span>Нет данных</span>
            )}
            {summary.taxDebt ? <span className="warn-text">Налоговая недоимка {rubles(summary.taxDebt)}</span> : null}
          </div>

          <div className="detail-row">
            <strong>Арбитраж (ответчик)</strong>
            <span>
              Дел: {summary.legalCases.total}, за 12 месяцев: {summary.legalCases.last12Months}, сумма исков{' '}
              {rubles(summary.legalCases.claimSum)}
            </span>
            {summary.legalCases.items.map((item) => (
              <small key={item.number ?? item.date}>
                {item.url ? (
                  <a className="table-link" href={item.url} rel="noopener noreferrer" target="_blank">
                    {item.number ?? 'Дело'}
                  </a>
                ) : (
                  item.number
                )}{' '}
                · {formatDate(item.date)}
                {item.plaintiff ? ` · истец: ${item.plaintiff}` : ''}
                {item.claim ? ` · ${rubles(item.claim)}` : ''}
              </small>
            ))}
          </div>

          {summary.kind === 'company' ? (
            <div className="detail-row">
              <strong>Судебные приставы</strong>
              <span>
                Производств: {summary.enforcements.count}, остаток долга {rubles(summary.enforcements.debtLeft)}
              </span>
              {summary.enforcements.items.map((item) => (
                <small key={item.number ?? item.date}>
                  {item.number} · {formatDate(item.date)} · {item.subject ?? '—'} · остаток {rubles(item.left)}
                </small>
              ))}
            </div>
          ) : null}

          {summary.finances?.length ? (
            <div className="detail-row">
              <strong>Финансы</strong>
              {summary.finances.map((row) => (
                <span key={row.year}>
                  {row.year}: выручка {rubles(row.revenue)}, чистая прибыль {rubles(row.profit)}
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

type CounterpartyPanelProps = {
  inn?: string | null;
  entityType: 'tender' | 'client' | 'prospect';
  entityId: string;
  // Tender cards: candidates found by the customer's name, and how to store the chosen INN.
  candidates?: CounterpartyCandidate[] | null;
  searchedAt?: string | null;
  onChooseInn?: (inn: string) => Promise<void>;
};

export function CounterpartyPanel({
  inn,
  entityType,
  entityId,
  candidates,
  searchedAt,
  onChooseInn
}: CounterpartyPanelProps) {
  const [result, setResult] = useState<CounterpartyCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [manualInn, setManualInn] = useState('');
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    setAllowed(canRunChecks());
  }, []);

  const load = useCallback(() => {
    if (!inn) {
      setResult(null);
      return;
    }

    fetchLatestCounterpartyCheck(inn)
      .then((loaded) => {
        setResult(loaded);
        setError(null);
      })
      .catch((caught) => {
        setError(caught instanceof ApiError ? caught.message : 'Не удалось загрузить проверку');
      });
  }, [inn]);

  useEffect(() => {
    load();
  }, [load]);

  async function runCheck(force: boolean) {
    if (!inn) {
      return;
    }

    setIsBusy(true);
    setError(null);

    try {
      setResult(await runCounterpartyCheck({ inn, force, entityType, entityId }));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Проверка не выполнена');
    } finally {
      setIsBusy(false);
    }
  }

  async function chooseInn(value: string) {
    if (!onChooseInn) {
      return;
    }

    setIsBusy(true);
    setError(null);

    try {
      await onChooseInn(value.replace(/\s/g, ''));
      setManualInn('');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Не удалось сохранить ИНН');
    } finally {
      setIsBusy(false);
    }
  }

  if (!inn) {
    return (
      <div className="entity-form">
        {error ? <p className="form-error">{error}</p> : null}
        <p className="muted-text">
          {onChooseInn
            ? 'ИНН заказчика не известен. Выберите заказчика среди найденных по названию или введите ИНН — после этого CRM проверит компанию.'
            : 'ИНН не указан: проверка невозможна. Добавьте ИНН в карточке.'}
        </p>
        {onChooseInn ? (
          <>
            {candidates && candidates.length > 0 ? (
              <div className="detail-list">
                {candidates.map((candidate) => (
                  <div className="detail-row" key={candidate.inn}>
                    <strong>{candidate.name}</strong>
                    <span>
                      ИНН {candidate.inn}
                      {candidate.region ? ` · регион ${candidate.region}` : ''}
                    </span>
                    {candidate.address ? <small>{candidate.address}</small> : null}
                    <div className="form-actions">
                      <button
                        className="secondary-button"
                        disabled={isBusy}
                        type="button"
                        onClick={() => void chooseInn(candidate.inn)}
                      >
                        Это заказчик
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
            ) : (
              <p className="muted-text">
                {searchedAt
                  ? `Поиск по названию ${formatDateTime(searchedAt)} ничего не дал.`
                  : 'Поиск по названию заказчика ещё не выполнялся: он идёт автоматически, когда тендер взят в работу.'}
              </p>
            )}
            <div className="form-grid">
              <label>
                ИНН заказчика
                <input
                  inputMode="numeric"
                  maxLength={12}
                  value={manualInn}
                  onChange={(event) => setManualInn(event.target.value)}
                />
              </label>
            </div>
            <div className="form-actions">
              <button
                className="primary-button"
                disabled={isBusy || !isInnLike(manualInn)}
                type="button"
                onClick={() => void chooseInn(manualInn)}
              >
                Сохранить ИНН
              </button>
            </div>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="entity-form">
      {error ? <p className="form-error">{error}</p> : null}
      {result?.check ? <CheckReport check={result.check} /> : <p className="muted-text">Проверки по ИНН {inn} ещё не было.</p>}
      {result?.client && entityType !== 'client' ? (
        <p>
          Клиент в CRM:{' '}
          <Link className="table-link" href={`/clients/${result.client.id}`}>
            {result.client.name}
          </Link>
        </p>
      ) : null}
      <div className="form-actions">
        {allowed ? (
          <button className="primary-button" disabled={isBusy} type="button" onClick={() => void runCheck(Boolean(result?.check))}>
            {isBusy ? 'Проверка…' : result?.check ? 'Обновить проверку' : 'Проверить'}
          </button>
        ) : null}
        <a className="secondary-button" href={rusprofileUrl(inn)} rel="noopener noreferrer" target="_blank">
          Открыть в Руспрофайле
        </a>
      </div>
    </div>
  );
}
