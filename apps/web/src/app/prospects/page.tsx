'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../components/app-shell';
import { StatCard } from '../../components/stat-card';
import {
  ApiError,
  fetchProspectSources,
  fetchProspectSummary,
  fetchProspects,
  importProspects,
  type ProspectFilters,
  type ProspectImportResult,
  type ProspectRow,
  type ProspectSummary
} from '../../lib/api';
import { formatDateTime } from '../../lib/tenders';
import { prospectStatusClass, prospectStatusLabels, scoreClass } from '../../lib/prospects';

const PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;

const defaultFilters: ProspectFilters = { onlyOpen: true };

const IMPORT_HINT =
  'company,inn,website,country,city,sector,problem,evidence_url,evidence_note,email\n' +
  'ООО «Пример»,,https://example.ru,Россия,Казань,Сервис,Заявки принимают вручную,https://…,Цитата из источника,info@example.ru';

/** A JSON list or {"items": [...]} is sent as is; anything else is treated as CSV. */
function toImportPayload(text: string): { csv?: string; items?: unknown[] } {
  const trimmed = text.trim();

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed: unknown = JSON.parse(trimmed);

    if (Array.isArray(parsed)) {
      return { items: parsed };
    }

    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)) {
      return { items: (parsed as { items: unknown[] }).items };
    }

    return { items: [parsed] };
  }

  return { csv: text };
}

export default function ProspectsPage() {
  const [prospects, setProspects] = useState<ProspectRow[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<ProspectSummary | null>(null);
  const [sources, setSources] = useState<string[]>([]);
  const [filters, setFilters] = useState<ProspectFilters>(defaultFilters);
  const [draftFilters, setDraftFilters] = useState<ProspectFilters>(defaultFilters);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importResult, setImportResult] = useState<ProspectImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const loadList = useCallback(() => {
    setIsLoading(true);
    fetchProspects({ ...filters, take: String(pageSize) })
      .then((page) => {
        setProspects(page.items);
        setTotal(page.total);
        setError(null);
      })
      .catch((caught) => {
        setError(
          caught instanceof ApiError && caught.status === 403
            ? 'Недостаточно прав для раздела «Поиск клиентов»'
            : 'Не удалось загрузить список компаний'
        );
      })
      .finally(() => setIsLoading(false));
  }, [filters, pageSize]);

  const loadSummary = useCallback(() => {
    fetchProspectSummary()
      .then(setSummary)
      .catch(() => setSummary(null));
    fetchProspectSources()
      .then(setSources)
      .catch(() => setSources([]));
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  function applyFilters(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPageSize(PAGE_SIZE);
    setFilters(draftFilters);
  }

  function setDraft(field: keyof ProspectFilters, value: string | boolean) {
    setDraftFilters((current) => ({ ...current, [field]: value }));
  }

  async function runImport(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setImportError(null);
    setImportResult(null);

    let payload: { csv?: string; items?: unknown[] };

    try {
      payload = toImportPayload(importText);
    } catch {
      setImportError('Не удалось разобрать JSON. Проверьте скобки и кавычки или вставьте CSV');
      return;
    }

    setIsImporting(true);

    try {
      const result = await importProspects(payload);
      setImportResult(result);
      setImportText('');
      loadList();
      loadSummary();
    } catch (caught) {
      setImportError(caught instanceof ApiError ? caught.message : 'Импорт не выполнен');
    } finally {
      setIsImporting(false);
    }
  }

  async function readFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (file) {
      setImportText(await file.text());
    }

    event.target.value = '';
  }

  return (
    <AppShell>
      <div className="content-band">
        {summary ? (
          <div className="stat-grid">
            <StatCard label="В работе" value={String(summary.open)} />
            <StatCard label="Новых за сутки" value={String(summary.newLastDay)} />
            <StatCard
              label="На проверке"
              value={String(summary.byStatus.review)}
              tone={summary.byStatus.review > 0 ? 'warn' : 'neutral'}
            />
            <StatCard label="Квалифицировано" value={String(summary.byStatus.qualified)} />
            <StatCard
              label="Контакт и переговоры"
              value={String(summary.byStatus.contact_approved + summary.byStatus.in_progress)}
              tone="good"
            />
            <StatCard label="Сделки" value={String(summary.byStatus.won)} tone="good" />
          </div>
        ) : null}

        <section className="table-surface">
          <div className="table-header">
            <div>
              <h2>Найденные компании</h2>
              <span>
                {isLoading ? 'Загрузка' : `Показано ${prospects.length} из ${total}`}
                {summary && summary.bySource.length > 0
                  ? ` · источники: ${summary.bySource.map((row) => `${row.source} (${row.count})`).join(', ')}`
                  : ''}
              </span>
            </div>
            <button className="primary-button" type="button" onClick={() => setShowImport((value) => !value)}>
              {showImport ? 'Скрыть импорт' : 'Импорт CSV / JSON'}
            </button>
          </div>

          {showImport ? (
            <form className="entity-form" onSubmit={runImport}>
              <p className="muted-text">
                Вставьте таблицу CSV (заголовки на русском или английском) или JSON-список от радара.
                Действуют те же правила, что и для автоматического приёма: без ссылки на доказательство
                компания уходит «На проверку», дубли не создаются, согласие на контакт из файла не
                принимается. До 500 строк за раз.
              </p>
              <label className="wide-field">
                Данные
                <textarea
                  rows={8}
                  value={importText}
                  placeholder={IMPORT_HINT}
                  onChange={(event) => setImportText(event.target.value)}
                />
              </label>
              <div className="form-actions">
                <label className="secondary-button">
                  Выбрать файл
                  <input accept=".csv,.json,.txt" hidden type="file" onChange={(event) => void readFile(event)} />
                </label>
                <button className="primary-button" disabled={isImporting || !importText.trim()} type="submit">
                  {isImporting ? 'Импорт' : 'Импортировать'}
                </button>
              </div>
              {importError ? <p className="form-error">{importError}</p> : null}
              {importResult ? (
                <p className="form-success">
                  Получено {importResult.received}: новых {importResult.created} (из них на проверку{' '}
                  {importResult.sentToReview}), дополнено {importResult.updated}, без изменений{' '}
                  {importResult.skipped}
                  {importResult.errors.length > 0
                    ? `, ошибок ${importResult.errors.length}: ${importResult.errors
                        .slice(0, 5)
                        .map((item) => `строка ${item.index + 1} — ${item.error}`)
                        .join('; ')}`
                    : ''}
                </p>
              ) : null}
            </form>
          ) : null}

          <form className="filter-grid" onSubmit={applyFilters}>
            <label>
              Поиск
              <input
                value={draftFilters.search ?? ''}
                onChange={(event) => setDraft('search', event.target.value)}
                placeholder="Компания, ИНН, сайт, город, проблема"
              />
            </label>
            <label>
              Статус
              <select value={draftFilters.status ?? ''} onChange={(event) => setDraft('status', event.target.value)}>
                <option value="">Все</option>
                {Object.entries(prospectStatusLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Источник
              <select value={draftFilters.source ?? ''} onChange={(event) => setDraft('source', event.target.value)}>
                <option value="">Все</option>
                {sources.map((source) => (
                  <option key={source} value={source}>
                    {source}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Оценка от
              <select
                value={draftFilters.minScore ?? ''}
                onChange={(event) => setDraft('minScore', event.target.value)}
              >
                <option value="">Любая</option>
                <option value="30">30</option>
                <option value="60">60</option>
                <option value="80">80</option>
              </select>
            </label>
            <label className="check-row filter-check">
              <input
                checked={Boolean(draftFilters.onlyOpen)}
                type="checkbox"
                onChange={(event) => setDraft('onlyOpen', event.target.checked)}
              />
              Без сделок и отказов
            </label>
            <button className="secondary-button filter-button" type="submit">
              Применить
            </button>
          </form>

          {error ? <p className="form-error">{error}</p> : null}

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Оценка</th>
                  <th>Компания</th>
                  <th>Проблема</th>
                  <th>Источник</th>
                  <th>Ответственный</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {prospects.map((prospect) => (
                  <tr key={prospect.id}>
                    <td>
                      <span className={scoreClass(prospect.score)}>{prospect.score}</span>
                    </td>
                    <td>
                      <Link className="table-link" href={`/prospects/${prospect.id}`}>
                        {prospect.company}
                      </Link>
                      <span className="table-meta">
                        {[prospect.city, prospect.country, prospect.sector, prospect.domain]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </td>
                    <td>
                      {prospect.problem ? prospect.problem.slice(0, 140) : '—'}
                      {prospect.reviewReason ? <div className="warn-text">{prospect.reviewReason}</div> : null}
                    </td>
                    <td>
                      {prospect.source ?? '—'}
                      <span className="table-meta">{formatDateTime(prospect.createdAt)}</span>
                    </td>
                    <td>{prospect.responsibleUser?.fullName ?? '—'}</td>
                    <td>
                      <span className={prospectStatusClass(prospect.status)}>
                        {prospectStatusLabels[prospect.status]}
                      </span>
                    </td>
                  </tr>
                ))}
                {!isLoading && prospects.length === 0 && !error ? (
                  <tr>
                    <td colSpan={6}>
                      Компаний пока нет. Они появятся, когда агент начнёт отправлять находки, или после импорта.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {prospects.length < total ? (
            <div className="pager">
              <span>
                Показано {prospects.length} из {total}
              </span>
              {pageSize < MAX_PAGE_SIZE ? (
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setPageSize((size) => Math.min(size + PAGE_SIZE, MAX_PAGE_SIZE))}
                >
                  Показать ещё
                </button>
              ) : (
                <span>Уточните фильтры, чтобы увидеть остальные</span>
              )}
            </div>
          ) : null}
        </section>
      </div>
    </AppShell>
  );
}
