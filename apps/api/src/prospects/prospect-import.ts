/**
 * Turns a record about a found company (from an agent, a parser or a pasted
 * CSV/JSON file) into prospect fields, and decides whether it can go straight
 * into the funnel or needs a person to check it first.
 *
 * Ported from the JAXGO Lead Center prototype: same evidence, consent and
 * scoring rules, with stricter checks (INN control digits, consent that only a
 * person can grant).
 */
import { createHash } from 'crypto';
import { isRecord, normalizeEmail, normalizePhone, text, type RawRecord } from '../integrations/normalize';

export type ProspectConsent = 'unknown' | 'opted_in' | 'not_allowed';

export type ParsedProspect = {
  externalId?: string;
  company: string;
  inn?: string;
  website?: string;
  domain?: string;
  country: string;
  city?: string;
  sector?: string;
  problem?: string;
  evidenceUrl?: string;
  evidenceNote?: string;
  contactEmail?: string;
  contactPhone?: string;
  // A source can report a refusal, never a consent.
  consentStatus: 'unknown' | 'not_allowed';
  fingerprint: string;
  score: number;
  scoreReason: string;
  status: 'new' | 'review';
  reviewReason?: string;
  payloadJson: Record<string, string | number | boolean | null | (string | number | boolean | null)[]>;
};

export type ParseOutcome = { ok: true; prospect: ParsedProspect } | { ok: false; error: string };

const DEFAULT_COUNTRY = 'Россия';
const MAX_PAYLOAD_KEYS = 30;
const MAX_PAYLOAD_TEXT = 1000;

type MappedField =
  | 'externalId'
  | 'company'
  | 'inn'
  | 'website'
  | 'country'
  | 'city'
  | 'sector'
  | 'problem'
  | 'evidenceUrl'
  | 'evidenceNote'
  | 'contactEmail'
  | 'contactPhone'
  | 'consent';

// Keys are compared lowercased with spaces and dashes turned into "_".
const FIELD_ALIASES: Record<MappedField, string[]> = {
  externalId: ['external_id', 'externalid', 'id', 'внешний_id'],
  company: ['company', 'company_name', 'companyname', 'name', 'компания', 'название', 'наименование', 'организация'],
  inn: ['inn', 'инн', 'tax_id'],
  website: ['website', 'site', 'url', 'сайт'],
  country: ['country', 'страна'],
  city: ['city', 'город'],
  sector: ['sector', 'industry', 'отрасль', 'сфера', 'сектор'],
  problem: ['problem', 'need', 'hypothesis', 'problem_hypothesis', 'проблема', 'потребность', 'гипотеза'],
  evidenceUrl: ['evidence_url', 'evidenceurl', 'proof_url', 'source_url', 'sourceurl', 'ссылка', 'ссылка_на_доказательство'],
  evidenceNote: ['evidence_note', 'evidencenote', 'evidence', 'proof', 'quote', 'доказательство', 'цитата'],
  contactEmail: ['contact_email', 'contactemail', 'email', 'e_mail', 'почта'],
  contactPhone: ['contact_phone', 'contactphone', 'phone', 'телефон'],
  consent: ['consent_status', 'consentstatus', 'consent', 'согласие']
};

const MAX_LENGTH: Record<Exclude<MappedField, 'consent'>, number> = {
  externalId: 200,
  company: 300,
  inn: 20,
  website: 500,
  country: 80,
  city: 120,
  sector: 200,
  problem: 3000,
  evidenceUrl: 1000,
  evidenceNote: 3000,
  contactEmail: 200,
  contactPhone: 40
};

const ALIAS_TO_FIELD = new Map<string, MappedField>(
  (Object.entries(FIELD_ALIASES) as [MappedField, string[]][]).flatMap(([field, aliases]) =>
    aliases.map((alias) => [alias, field] as const)
  )
);

const REFUSAL_VALUES = ['not_allowed', 'no', 'нет', 'запрет', 'отказ', 'запрещено'];
const CONSENT_VALUES = ['opted_in', 'yes', 'да', 'есть', 'согласие есть', 'согласен'];

function normalizeKey(key: string) {
  return key.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** Adds https:// to a bare domain; undefined when the value is not an http(s) address. */
export function normalizeUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  let candidate = value.trim();

  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    if (/\s/.test(candidate) || !candidate.includes('.')) {
      return undefined;
    }

    candidate = `https://${candidate}`;
  }

  try {
    const url = new URL(candidate);

    return ['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.') ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export function siteDomain(website: string | undefined | null): string | undefined {
  if (!website) {
    return undefined;
  }

  try {
    return new URL(website).hostname.toLowerCase().replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}

/** Russian INN: 10 digits for companies, 12 for individuals, with control digits. */
export function isValidInn(value: string): boolean {
  if (!/^\d{10}$|^\d{12}$/.test(value)) {
    return false;
  }

  const digits = value.split('').map(Number);
  const check = (weights: number[]) =>
    (weights.reduce((sum, weight, index) => sum + weight * digits[index], 0) % 11) % 10;

  if (digits.length === 10) {
    return check([2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[9];
  }

  return (
    check([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[10] &&
    check([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[11]
  );
}

const LEGAL_FORMS = new Set([
  'ооо', 'оао', 'зао', 'пао', 'ао', 'нао', 'ип', 'тоо', 'чуп', 'уп', 'муп', 'гуп', 'фгуп', 'ано', 'нко',
  'llc', 'ltd', 'inc', 'gmbh', 'llp', 'plc', 'corp', 'co'
]);

/** Company name without legal form, quotes, case and punctuation. */
export function normalizeCompanyName(name: string) {
  return name
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((word) => word && !LEGAL_FORMS.has(word))
    .join(' ');
}

export function companyFingerprint(company: string, country: string, city?: string | null) {
  const base = [normalizeCompanyName(company), country.trim().toLowerCase(), (city ?? '').trim().toLowerCase()].join('|');

  return createHash('sha256').update(base, 'utf8').digest('hex');
}

type ScoreInput = {
  evidenceUrl?: string | null;
  evidenceNote?: string | null;
  problem?: string | null;
  website?: string | null;
  contactEmail?: string | null;
  consentStatus?: ProspectConsent | null;
};

const TARGET_WORDS = [
  'заявк', 'обращен', 'заказ', 'клиент', 'ручн', 'прайс', 'остатк', 'смет', 'тендер', 'контрагент',
  'интеграц', 'автоматизац', 'crm', 'диспетчер', 'склад', 'запис', 'excel', 'учет', 'учёт'
];

/** Prioritisation heuristic 0-100 with its explanation. Not a probability of a deal. */
export function scoreProspect(input: ScoreInput) {
  let score = 0;
  const notes: string[] = [];
  const problem = input.problem ?? '';
  const evidenceNote = input.evidenceNote ?? '';

  if (input.evidenceUrl && evidenceNote.length >= 25) {
    score += 20;
    notes.push('ссылка и описание доказательства');
  } else if (input.evidenceUrl) {
    score += 8;
    notes.push('есть ссылка на источник');
  }

  if (problem.length >= 30) {
    score += 25;
    notes.push('описана конкретная проблема');
  } else if (problem) {
    score += 10;
    notes.push('описана потребность');
  }

  const lowered = problem.toLowerCase();
  const matches = TARGET_WORDS.filter((word) => lowered.includes(word)).length;

  if (matches > 0) {
    score += Math.min(25, 5 * matches);
    notes.push('соответствует целевым задачам');
  }

  if (input.website) {
    score += 10;
    notes.push('есть сайт');
  }

  if (input.contactEmail) {
    score += 5;
    notes.push('есть общий контакт');
  }

  if (input.consentStatus === 'opted_in') {
    score += 15;
    notes.push('согласие на контакт подтверждено');
  }

  return {
    score: Math.min(100, score),
    reason: notes.join('; ') || 'требуется ручная квалификация'
  };
}

type PayloadScalar = string | number | boolean | null;

function payloadScalar(value: unknown): PayloadScalar | undefined {
  if (value === null || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string') {
    return value.slice(0, MAX_PAYLOAD_TEXT);
  }

  return undefined;
}

/** Keeps scalars and lists of scalars from the source; nested objects are dropped. */
function payloadValue(value: unknown): PayloadScalar | PayloadScalar[] | undefined {
  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map(payloadScalar)
      .filter((item): item is PayloadScalar => item !== undefined);
  }

  return payloadScalar(value);
}

export function parseProspect(raw: unknown): ParseOutcome {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Ожидается объект' };
  }

  const values: Partial<Record<MappedField, string>> = {};
  const payloadJson: ParsedProspect['payloadJson'] = {};

  for (const [key, value] of Object.entries(raw)) {
    const field = ALIAS_TO_FIELD.get(normalizeKey(key));

    if (field) {
      if (values[field] === undefined) {
        values[field] = text(value, field === 'consent' ? 40 : MAX_LENGTH[field]);
      }

      continue;
    }

    if (Object.keys(payloadJson).length < MAX_PAYLOAD_KEYS) {
      const stored = payloadValue(value);

      if (stored !== undefined) {
        payloadJson[key.slice(0, 100)] = stored;
      }
    }
  }

  const company = values.company;

  if (!company) {
    return { ok: false, error: 'Не указано название компании' };
  }

  const reviewReasons: string[] = [];
  const country = values.country ?? DEFAULT_COUNTRY;

  let inn: string | undefined;
  const rawInn = values.inn?.replace(/\s/g, '');

  if (rawInn) {
    if (isValidInn(rawInn)) {
      inn = rawInn;
    } else {
      payloadJson.rejectedInn = rawInn;
      reviewReasons.push('ИНН не прошёл проверку');
    }
  }

  const website = normalizeUrl(values.website);

  if (values.website && !website) {
    payloadJson.rejectedWebsite = values.website;
    reviewReasons.push('Сайт указан некорректно');
  }

  const evidenceUrl = normalizeUrl(values.evidenceUrl);

  if (values.evidenceUrl && !evidenceUrl) {
    payloadJson.rejectedEvidenceUrl = values.evidenceUrl;
    reviewReasons.push('Ссылка на доказательство некорректна');
  } else if (!evidenceUrl) {
    reviewReasons.push('Нет ссылки на доказательство');
  }

  if (!values.problem) {
    reviewReasons.push('Не описана потребность');
  }

  let consentStatus: ParsedProspect['consentStatus'] = 'unknown';
  const consent = values.consent?.toLowerCase();

  if (consent && REFUSAL_VALUES.includes(consent)) {
    consentStatus = 'not_allowed';
  } else if (consent && CONSENT_VALUES.includes(consent)) {
    // Consent is recorded by a person with its basis; a source only reports it.
    payloadJson.claimedConsent = 'opted_in';
  }

  const contactEmail = normalizeEmail(values.contactEmail);
  const contactPhone = normalizePhone(values.contactPhone);
  const { score, reason } = scoreProspect({
    evidenceUrl,
    evidenceNote: values.evidenceNote,
    problem: values.problem,
    website,
    contactEmail,
    consentStatus
  });

  return {
    ok: true,
    prospect: {
      externalId: values.externalId,
      company,
      inn,
      website,
      domain: siteDomain(website),
      country,
      city: values.city,
      sector: values.sector,
      problem: values.problem,
      evidenceUrl,
      evidenceNote: values.evidenceNote,
      contactEmail,
      contactPhone,
      consentStatus,
      fingerprint: companyFingerprint(company, country, values.city),
      score,
      scoreReason: reason,
      status: reviewReasons.length > 0 ? 'review' : 'new',
      reviewReason: reviewReasons.length > 0 ? reviewReasons.join('; ') : undefined,
      payloadJson
    }
  };
}

/**
 * Parses CSV text as saved by Excel or Google Sheets: comma, semicolon or tab
 * separated, quoted fields with commas, quotes and line breaks, optional BOM.
 */
export function parseCsv(input: string): RawRecord[] {
  const source = input.replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [';', '\t', ','].reduce((best, candidate) =>
    firstLine.split(candidate).length > firstLine.split(best).length ? candidate : best
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];

    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') {
        index += 1;
      }

      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const [header, ...data] = rows;

  if (!header) {
    return [];
  }

  const keys = header.map((key) => key.trim());

  return data
    .filter((cells) => cells.some((cell) => cell.trim() !== ''))
    .map((cells) =>
      Object.fromEntries(keys.map((key, index) => [key, (cells[index] ?? '').trim()]).filter(([key]) => key))
    );
}

/** Template offer draft. Never sent by the CRM; makes no claims about the company beyond the hypothesis. */
export function draftProposal(prospect: { company: string; problem?: string | null }) {
  const problem = prospect.problem?.trim() || 'оптимизация обработки заявок и повторяющихся процессов';

  return [
    `Тема: Возможности автоматизации для ${prospect.company}`,
    '',
    'Здравствуйте!',
    '',
    'Мы в JAXGO разрабатываем небольшие решения для автоматизации бизнес-процессов: ' +
      'приём заявок, обработка данных, интеграции, автоматические уведомления.',
    '',
    `В качестве предварительной гипотезы мы рассматриваем задачу: ${problem}. ` +
      'Хотели бы уточнить, действительно ли это направление актуально для вас.',
    '',
    'Если тема интересна, можем показать короткую демонстрацию типового сценария ' +
      'и обсудить ожидаемый результат, сроки и бюджет.',
    '',
    'Команда JAXGO',
    '',
    '---',
    'ВНУТРЕННЕЕ ПРИМЕЧАНИЕ (не отправлять): это черновик, а не сообщение клиенту. ' +
      'Перед отправкой проверить сведения и наличие основания для контакта с адресатом.'
  ].join('\n');
}
