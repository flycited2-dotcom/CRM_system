import type { CounterpartyVerdict } from './api';
import { getStoredUser } from './auth';

export const verdictLabels: Record<CounterpartyVerdict, string> = {
  ok: 'Существенных рисков нет',
  attention: 'Требует внимания',
  risk: 'Есть риски',
  not_found: 'Не найдена',
  error: 'Проверка не выполнена'
};

export function verdictClass(verdict: CounterpartyVerdict) {
  if (verdict === 'ok') {
    return 'status status-good';
  }

  if (verdict === 'risk') {
    return 'status status-hot';
  }

  return verdict === 'attention' ? 'status status-warn' : 'status status-muted';
}

export const triggerLabels: Record<string, string> = {
  manual: 'вручную',
  tender: 'автоматически: тендер',
  prospect: 'автоматически: найденная компания',
  client: 'автоматически: новый клиент'
};

/** Rusprofile search by INN; the person opens it with their own subscription. */
export function rusprofileUrl(inn: string) {
  return `https://www.rusprofile.ru/search-advanced?query=${encodeURIComponent(inn)}`;
}

export function rubles(value?: number | null) {
  return value === undefined || value === null ? '—' : `${Math.round(value).toLocaleString('ru-RU')} ₽`;
}

export function isInnLike(value: string) {
  return /^\d{10}$|^\d{12}$/.test(value.replace(/\s/g, ''));
}

export function canRunChecks() {
  const user = getStoredUser();
  return Boolean(user && (user.role === 'owner' || user.permissions.includes('counterparty.check')));
}
