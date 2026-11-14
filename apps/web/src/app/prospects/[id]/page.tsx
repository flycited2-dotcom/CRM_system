'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../../components/app-shell';
import { CounterpartyPanel } from '../../../components/counterparty-panel';
import {
  addProspectNote,
  ApiError,
  changeProspectStatus,
  createClientFromProspect,
  deleteProspect,
  fetchProspect,
  fetchProspectHistory,
  fetchUsers,
  generateProspectProposal,
  setProspectConsent,
  updateProspect,
  type ConsentStatus,
  type ProspectHistoryItem,
  type ProspectRow,
  type ProspectStatus,
  type UserRow
} from '../../../lib/api';
import { consentLabels, contactStatuses, prospectStatusLabels } from '../../../lib/prospects';
import { formatDateTime } from '../../../lib/tenders';

const tabs = [
  ['overview', 'Общее'],
  ['work', 'Работа'],
  ['edit', 'Данные'],
  ['counterparty', 'Проверка'],
  ['history', 'История']
] as const;

type TabKey = (typeof tabs)[number][0];

const editableFields = [
  ['company', 'Компания'],
  ['inn', 'ИНН'],
  ['website', 'Сайт'],
  ['country', 'Страна'],
  ['city', 'Город'],
  ['sector', 'Отрасль'],
  ['contactEmail', 'Общая почта компании'],
  ['contactPhone', 'Общий телефон компании'],
  ['evidenceUrl', 'Ссылка на доказательство'],
  ['problem', 'Гипотеза проблемы'],
  ['evidenceNote', 'Что найдено в источнике']
] as const;

type EditableField = (typeof editableFields)[number][0];
type EditForm = Record<EditableField, string>;

const wideFields: EditableField[] = ['problem', 'evidenceNote'];

const historyLabels: Record<string, string> = {
  'prospect.create': 'Получена компания',
  'prospect.import_update': 'Дополнена из источника',
  'prospect.update': 'Изменены данные',
  'prospect.status': 'Смена статуса',
  'prospect.consent': 'Основание для контакта',
  'prospect.note': 'Заметка',
  'prospect.proposal': 'Черновик КП',
  'prospect.create_client': 'Создан клиент',
  'prospect.delete': 'Удалена'
};

function toEditForm(prospect: ProspectRow): EditForm {
  return Object.fromEntries(
    editableFields.map(([field]) => [field, (prospect[field] as string | null | undefined) ?? ''])
  ) as EditForm;
}

function historyDetail(item: ProspectHistoryItem) {
  const before = (item.oldValueJson ?? {}) as Record<string, unknown>;
  const after = (item.newValueJson ?? {}) as Record<string, unknown>;

  if (item.action === 'prospect.status') {
    const from = prospectStatusLabels[before.status as ProspectStatus];
    const to = prospectStatusLabels[after.status as ProspectStatus];

    return [from && to ? `${from} → ${to}` : null, after.comment as string | null].filter(Boolean).join('. ');
  }

  if (item.action === 'prospect.consent') {
    return [consentLabels[after.consentStatus as ConsentStatus], after.basis as string | null]
      .filter(Boolean)
      .join(': ');
  }

  if (item.action === 'prospect.note') {
    return after.text as string;
  }

  if (item.action === 'prospect.create') {
    return [`Источник: ${String(after.source ?? '—')}`, after.reviewReason as string | null]
      .filter(Boolean)
      .join('. ');
  }

  if (item.action === 'prospect.import_update' && Array.isArray(after.filled)) {
    return `Заполнено: ${after.filled.join(', ')}`;
  }

  return null;
}

export default function ProspectPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [prospect, setProspect] = useState<ProspectRow | null>(null);
  const [history, setHistory] = useState<ProspectHistoryItem[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [form, setForm] = useState<EditForm | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [statusComment, setStatusComment] = useState('');
  const [consentStatus, setConsentStatus] = useState<ConsentStatus>('unknown');
  const [consentBasis, setConsentBasis] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [loaded, loadedHistory] = await Promise.all([
        fetchProspect(params.id),
        fetchProspectHistory(params.id)
      ]);
      setProspect(loaded);
      setForm(toEditForm(loaded));
      setConsentStatus(loaded.consentStatus);
      setConsentBasis(loaded.consentBasis ?? '');
      setHistory(loadedHistory);
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 404
          ? 'Компания не найдена'
          : 'Не удалось загрузить компанию'
      );
    }
  }, [params.id]);

  useEffect(() => {
    void load();
    fetchUsers()
      .then(setUsers)
      .catch(() => setUsers([]));
  }, [load]);

  /** Runs an action, reloads the card and shows the outcome. */
  async function run(action: () => Promise<unknown>, success: string, failure: string) {
    setIsBusy(true);
    setError(null);
    setNotice(null);

    try {
      await action();
      await load();
      setNotice(success);
      return true;
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : failure);
      return false;
    } finally {
      setIsBusy(false);
    }
  }

  if (!prospect || !form) {
    return (
      <AppShell>
        <div className="content-band">
          {error ? <p className="form-error">{error}</p> : null}
          <section className="table-surface">
            <div className="table-header">
              <h2>{error ? 'Компания недоступна' : 'Загрузка'}</h2>
            </div>
          </section>
        </div>
      </AppShell>
    );
  }

  const current = prospect;
  const canContact = current.consentStatus === 'opted_in' && Boolean(current.consentBasis);
  const canCreateClient =
    !current.clientId && ['contact_approved', 'in_progress', 'won'].includes(current.status);
  const claimedConsent = current.payloadJson?.claimedConsent === 'opted_in';

  async function handleStatus(status: ProspectStatus) {
    if (status === current.status) {
      return;
    }

    const changed = await run(
      () => changeProspectStatus(current.id, status, statusComment),
      `Статус: ${prospectStatusLabels[status]}`,
      'Не удалось сменить статус'
    );

    if (changed) {
      setStatusComment('');
    }
  }

  async function saveConsent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(
      () => setProspectConsent(current.id, consentStatus, consentBasis),
      'Основание для контакта сохранено',
      'Не удалось сохранить основание'
    );
  }

  async function saveResponsible(userId: string) {
    await run(
      () => updateProspect(current.id, { responsibleUserId: userId || null }),
      'Ответственный сохранён',
      'Не удалось назначить ответственного'
    );
  }

  async function saveNote(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (await run(() => addProspectNote(current.id, note), 'Заметка добавлена', 'Не удалось добавить заметку')) {
      setNote('');
    }
  }

  async function saveData(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!form) {
      return;
    }

    await run(() => updateProspect(current.id, form), 'Данные сохранены', 'Не удалось сохранить данные');
  }

  async function remove() {
    if (!window.confirm(`Удалить «${current.company}»? Агент не сможет добавить её снова.`)) {
      return;
    }

    try {
      await deleteProspect(current.id);
      router.replace('/prospects');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Не удалось удалить');
    }
  }

  return (
    <AppShell>
      <div className="content-band">
        {error ? <p className="form-error">{error}</p> : null}
        {notice ? <p className="form-success">{notice}</p> : null}
        <section className="client-card">
          <div className="client-card-header">
            <div>
              <span className="eyebrow">
                {prospectStatusLabels[current.status]} · оценка {current.score}
              </span>
              <h2>{current.company}</h2>
              <p>
                {[current.city, current.country, current.sector, current.inn ? `ИНН ${current.inn}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {current.reviewReason ? <p className="warn-text">Требует проверки: {current.reviewReason}</p> : null}
            </div>
            <button className="secondary-button" type="button" onClick={() => router.push('/prospects')}>
              К списку
            </button>
          </div>

          <div className="tabs">
            {tabs.map(([key, label]) => (
              <button
                key={key}
                className={activeTab === key ? 'tab tab-active' : 'tab'}
                type="button"
                onClick={() => setActiveTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {activeTab === 'overview' ? (
            <div className="detail-list">
              <div className="detail-row">
                <strong>Гипотеза проблемы</strong>
                <span>{current.problem ?? 'Не описана'}</span>
              </div>
              <div className="detail-row">
                <strong>Доказательство</strong>
                {current.evidenceUrl ? (
                  <a className="table-link" href={current.evidenceUrl} rel="noopener noreferrer" target="_blank">
                    {current.evidenceUrl}
                  </a>
                ) : (
                  <span className="warn-text">Ссылки нет</span>
                )}
                <small>{current.evidenceNote ?? 'Описание не приложено'}</small>
              </div>
              <div className="detail-row">
                <strong>Оценка {current.score} из 100</strong>
                <span>{current.scoreReason ?? '—'}</span>
                <small>Это порядок разбора, а не вероятность сделки</small>
              </div>
              <div className="detail-row">
                <strong>Сайт и контакты компании</strong>
                {current.website ? (
                  <a className="table-link" href={current.website} rel="noopener noreferrer" target="_blank">
                    {current.website}
                  </a>
                ) : (
                  <span>Сайт не указан</span>
                )}
                <span>{[current.contactEmail, current.contactPhone].filter(Boolean).join(' · ') || 'Контактов нет'}</span>
              </div>
              <div className="detail-row">
                <strong>Контакт</strong>
                <span>{consentLabels[current.consentStatus]}</span>
                <small>{current.consentBasis ?? 'Основание не записано'}</small>
              </div>
              {current.client ? (
                <div className="detail-row">
                  <strong>Клиент</strong>
                  <Link className="table-link" href={`/clients/${current.client.id}`}>
                    {current.client.name}
                  </Link>
                </div>
              ) : null}
              <div className="detail-row">
                <strong>Источник</strong>
                <span>{current.integration?.name ?? current.source ?? '—'}</span>
                <small>
                  Впервые {formatDateTime(current.firstSeenAt)}, последний раз {formatDateTime(current.lastSeenAt)}
                </small>
              </div>
            </div>
          ) : null}

          {activeTab === 'work' ? (
            <div className="entity-form">
              <div className="form-grid">
                <label>
                  Статус
                  <select
                    disabled={isBusy}
                    value={current.status}
                    onChange={(event) => void handleStatus(event.target.value as ProspectStatus)}
                  >
                    {Object.entries(prospectStatusLabels).map(([value, label]) => (
                      <option
                        key={value}
                        disabled={!canContact && contactStatuses.includes(value as ProspectStatus)}
                        value={value}
                      >
                        {label}
                        {!canContact && contactStatuses.includes(value as ProspectStatus) ? ' — нужно основание' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Комментарий к смене статуса
                  <input value={statusComment} onChange={(event) => setStatusComment(event.target.value)} />
                </label>
                <label>
                  Ответственный
                  <select
                    disabled={isBusy}
                    value={current.responsibleUserId ?? ''}
                    onChange={(event) => void saveResponsible(event.target.value)}
                  >
                    <option value="">Не назначен</option>
                    {users.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.fullName}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <form className="entity-form" onSubmit={saveConsent}>
                <h3>Основание для контакта</h3>
                <p className="muted-text">
                  Найденный адрес — не согласие. Отметьте «Контакт разрешён», только если компания сама
                  обратилась или дала согласие, и запишите, кто, когда и как.
                  {claimedConsent ? ' Источник сообщил о согласии, но его нужно подтвердить.' : ''}
                </p>
                <div className="form-grid">
                  <label>
                    Контакт
                    <select
                      value={consentStatus}
                      onChange={(event) => setConsentStatus(event.target.value as ConsentStatus)}
                    >
                      {Object.entries(consentLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="wide-field">
                    Основание
                    <textarea
                      value={consentBasis}
                      placeholder="Например: 14.11 директор ответил на заявку с сайта и попросил КП"
                      onChange={(event) => setConsentBasis(event.target.value)}
                    />
                  </label>
                </div>
                <div className="form-actions">
                  <button className="secondary-button" disabled={isBusy} type="submit">
                    Сохранить основание
                  </button>
                </div>
              </form>

              <form className="entity-form" onSubmit={saveNote}>
                <h3>Заметка</h3>
                <label className="wide-field">
                  <textarea value={note} onChange={(event) => setNote(event.target.value)} />
                </label>
                <div className="form-actions">
                  <button className="secondary-button" disabled={isBusy || !note.trim()} type="submit">
                    Добавить заметку
                  </button>
                </div>
              </form>

              <div className="entity-form">
                <h3>Черновик КП</h3>
                <p className="muted-text">CRM ничего не отправляет: черновик можно скопировать и проверить.</p>
                {current.proposalDraft ? (
                  <label className="wide-field">
                    <textarea readOnly rows={14} value={current.proposalDraft} />
                  </label>
                ) : null}
                <div className="form-actions">
                  <button
                    className="secondary-button"
                    disabled={isBusy}
                    type="button"
                    onClick={() =>
                      void run(
                        () => generateProspectProposal(current.id),
                        'Черновик КП подготовлен',
                        'Не удалось подготовить черновик'
                      )
                    }
                  >
                    {current.proposalDraft ? 'Пересоздать черновик' : 'Подготовить черновик'}
                  </button>
                  {current.proposalDraft ? (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(current.proposalDraft ?? '')
                          .then(() => setNotice('Черновик скопирован'))
                      }
                    >
                      Скопировать
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="form-actions">
                {canCreateClient ? (
                  <button
                    className="primary-button"
                    disabled={isBusy}
                    type="button"
                    onClick={() =>
                      void run(
                        () => createClientFromProspect(current.id),
                        'Клиент создан',
                        'Не удалось создать клиента'
                      )
                    }
                  >
                    Создать клиента
                  </button>
                ) : null}
                <button className="secondary-button" disabled={isBusy} type="button" onClick={() => void remove()}>
                  Удалить
                </button>
              </div>
            </div>
          ) : null}

          {activeTab === 'edit' ? (
            <form className="entity-form" onSubmit={saveData}>
              <div className="form-grid">
                {editableFields.map(([field, label]) => (
                  <label key={field} className={wideFields.includes(field) ? 'wide-field' : undefined}>
                    {label}
                    {wideFields.includes(field) ? (
                      <textarea
                        value={form[field]}
                        onChange={(event) => setForm((value) => value && { ...value, [field]: event.target.value })}
                      />
                    ) : (
                      <input
                        value={form[field]}
                        onChange={(event) => setForm((value) => value && { ...value, [field]: event.target.value })}
                      />
                    )}
                  </label>
                ))}
              </div>
              <div className="form-actions">
                <button className="primary-button" disabled={isBusy} type="submit">
                  {isBusy ? 'Сохранение' : 'Сохранить'}
                </button>
              </div>
            </form>
          ) : null}

          {activeTab === 'counterparty' ? (
            <CounterpartyPanel entityId={prospect.id} entityType="prospect" inn={prospect.inn} />
          ) : null}

          {activeTab === 'history' ? (
            <div className="detail-list">
              {history.map((item) => (
                <div className="detail-row" key={item.id}>
                  <strong>{historyLabels[item.action] ?? item.action}</strong>
                  {historyDetail(item) ? <span>{historyDetail(item)}</span> : null}
                  <span>{item.user?.fullName ?? 'Система'}</span>
                  <small>{formatDateTime(item.createdAt)}</small>
                </div>
              ))}
              {history.length === 0 ? <p className="muted-text">История пока пустая</p> : null}
            </div>
          ) : null}
        </section>
      </div>
    </AppShell>
  );
}
