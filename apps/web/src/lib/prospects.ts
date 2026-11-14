import type { ConsentStatus, ProspectStatus } from './api';

// Order follows the funnel: from the find to the first deal.
export const prospectStatusLabels: Record<ProspectStatus, string> = {
  new: 'Новый',
  review: 'На проверке',
  qualified: 'Квалифицирован',
  contact_approved: 'Контакт согласован',
  in_progress: 'Переговоры',
  won: 'Сделка',
  lost: 'Отказ'
};

export const consentLabels: Record<ConsentStatus, string> = {
  unknown: 'Основания нет',
  opted_in: 'Контакт разрешён',
  not_allowed: 'Контакт запрещён'
};

// Statuses that need a recorded consent basis.
export const contactStatuses: ProspectStatus[] = ['contact_approved', 'in_progress'];

export function prospectStatusClass(status: ProspectStatus) {
  if (status === 'won' || status === 'contact_approved' || status === 'in_progress') {
    return 'status status-good';
  }

  if (status === 'lost') {
    return 'status status-warn';
  }

  if (status === 'review') {
    return 'status status-hot';
  }

  return status === 'new' ? 'status status-muted' : 'status';
}

export function scoreClass(score: number) {
  if (score >= 60) {
    return 'status status-good';
  }

  return score >= 30 ? 'status' : 'status status-muted';
}
