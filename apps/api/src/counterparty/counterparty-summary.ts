/**
 * Turns Checko answers into the summary the CRM shows, and decides the verdict.
 *
 * Pure functions: no network, no database. The field names are Checko's
 * (Russian), see https://checko.ru/integration/api. Anything missing is treated
 * as "no data", never as "clean".
 */

export type CheckoRaw = {
  company?: unknown;
  entrepreneur?: unknown;
  reliability?: unknown;
  legalCases?: unknown;
  enforcements?: unknown;
  finances?: unknown;
};

export type CounterpartyKind = 'company' | 'entrepreneur';

export type CounterpartySummary = {
  inn: string;
  kind: CounterpartyKind;
  name: string;
  fullName?: string;
  ogrn?: string;
  status?: string;
  active: boolean;
  liquidation?: { date?: string; reason?: string };
  registeredAt?: string;
  region?: string;
  address?: string;
  okved?: string;
  employees?: number;
  taxDebt?: number;
  flags: string[];
  dangers: string[];
  reliability?: {
    balance?: { positive: number; attention: number; negative: number };
    scale?: number;
    nominal?: { level: number; text?: string };
    financial?: { level: number; text?: string };
    positive: string[];
    attention: string[];
    negative: string[];
  };
  legalCases: {
    total: number;
    claimSum: number;
    last12Months: number;
    items: {
      number?: string;
      date?: string;
      court?: string;
      claim?: number;
      url?: string;
      plaintiff?: string;
      active?: boolean;
    }[];
  };
  enforcements: {
    count: number;
    debtLeft: number;
    items: { number?: string; date?: string; subject?: string; debt?: number; left?: number }[];
  };
  finances?: { year: number; revenue?: number; profit?: number }[];
};

export type CounterpartyVerdictResult = {
  verdict: 'ok' | 'attention' | 'risk';
  reasons: string[];
};

const MAX_ITEMS = 10;
const BAILIFF_DEBT_RISK = 100_000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : undefined;
}

function list(value: unknown): Rec[] {
  return Array.isArray(value) ? value.map(rec).filter((item): item is Rec => Boolean(item)) : [];
}

function str(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.trim() || undefined;
  }

  return typeof value === 'number' ? String(value) : undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }

  return undefined;
}

function yes(value: unknown): boolean {
  return value === true;
}

function daysBetween(from: string | undefined, now: Date): number | undefined {
  if (!from) {
    return undefined;
  }

  const time = Date.parse(from);

  return Number.isNaN(time) ? undefined : (now.getTime() - time) / DAY_MS;
}

function money(value: number) {
  return `${Math.round(value).toLocaleString('ru-RU')} ₽`;
}

/** A status that means the subject no longer operates or is winding down. */
function inactiveStatus(text: string | undefined) {
  return Boolean(text && /ликвид|прекрат|исключ|банкрот|реорганиз.*прекращ|недейств/i.test(text));
}

function readReliability(value: unknown): CounterpartySummary['reliability'] {
  const data = rec(value);

  if (!data) {
    return undefined;
  }

  const balance = rec(data['Баланс']);
  const nominal = rec(data['Номинальность']);
  const financial = rec(data['ФинРиски']);
  const factors = list(data['Факторы']);
  const texts = (type: string) =>
    factors.filter((factor) => factor['Тип'] === type).map((factor) => str(factor['Текст'])).filter(Boolean) as string[];

  return {
    balance: balance
      ? { positive: num(balance['Полож']) ?? 0, attention: num(balance['ТрВним']) ?? 0, negative: num(balance['Негатив']) ?? 0 }
      : undefined,
    scale: num(data['Масштаб']),
    nominal: num(nominal?.['Уровень']) !== undefined ? { level: num(nominal?.['Уровень']) as number, text: str(nominal?.['Наим']) } : undefined,
    financial:
      num(financial?.['Уровень']) !== undefined
        ? { level: num(financial?.['Уровень']) as number, text: str(financial?.['Наим']) }
        : undefined,
    positive: texts('Полож'),
    attention: texts('ТрВним'),
    negative: texts('Негатив')
  };
}

function readLegalCases(value: unknown, now: Date): CounterpartySummary['legalCases'] {
  const data = rec(value);
  const records = list(data?.['Записи']);
  const items = records.map((item) => ({
    number: str(item['Номер']),
    date: str(item['Дата']),
    court: str(item['Суд']),
    claim: num(item['СуммИск']),
    url: str(item['СтрКАД']),
    plaintiff: list(item['Ист'])
      .map((party) => str(party['Наим']))
      .filter(Boolean)
      .join(', ') || undefined,
    active: typeof item['ПрАктив'] === 'boolean' ? (item['ПрАктив'] as boolean) : undefined
  }));

  return {
    total: num(data?.['ЗапВсего']) ?? records.length,
    claimSum: num(data?.['ОбщСуммИск']) ?? items.reduce((sum, item) => sum + (item.claim ?? 0), 0),
    last12Months: items.filter((item) => {
      const days = daysBetween(item.date, now);
      return days !== undefined && days <= 365;
    }).length,
    items: items.slice(0, MAX_ITEMS)
  };
}

function readEnforcements(value: unknown): CounterpartySummary['enforcements'] {
  const items = list(rec(value)?.['Записи']).map((item) => ({
    number: str(item['ИспПрНомер']),
    date: str(item['ИспПрДата']),
    subject: str(item['ПредмИсп']),
    debt: num(item['СумДолг']),
    left: num(item['ОстЗадолж'])
  }));

  return {
    count: items.length,
    debtLeft: items.reduce((sum, item) => sum + (item.left ?? 0), 0),
    items: items.slice(0, MAX_ITEMS)
  };
}

function readFinances(value: unknown): CounterpartySummary['finances'] {
  const data = rec(value);

  if (!data) {
    return undefined;
  }

  const years = Object.keys(data)
    .filter((key) => /^\d{4}$/.test(key))
    .map(Number)
    .sort((a, b) => b - a)
    .slice(0, 3);

  if (years.length === 0) {
    return undefined;
  }

  return years.map((year) => {
    const lines = rec(data[String(year)]);
    return { year, revenue: num(lines?.['2110']), profit: num(lines?.['2400']) };
  });
}

export function buildSummary(inn: string, raw: CheckoRaw, now: Date = new Date()): CounterpartySummary {
  const company = rec(raw.company);
  const entrepreneur = rec(raw.entrepreneur);
  const kind: CounterpartyKind = company || inn.length !== 12 ? 'company' : 'entrepreneur';
  const subject = company ?? entrepreneur ?? {};
  const status = str(rec(subject['Статус'])?.['Наим']) ?? str(subject['Статус']);
  const liquidationSource = rec(subject['Ликвид']) ?? rec(subject['Прекращ']);
  const liquidation = liquidationSource
    ? { date: str(liquidationSource['Дата']), reason: str(liquidationSource['Наим']) }
    : undefined;
  const address = rec(subject['ЮрАдрес']);
  const okved = rec(subject['ОКВЭД']);
  const taxes = rec(subject['Налоги']);
  const flags: string[] = [];
  const dangers: string[] = [];

  if (kind === 'company') {
    const massAddress = Array.isArray(address?.['МассАдрес']) && (address?.['МассАдрес'] as unknown[]).length > 0;

    if (yes(address?.['Недост'])) dangers.push('Адрес признан недостоверным');
    if (yes(subject['ДисквЛица'])) dangers.push('В руководстве есть дисквалифицированные лица');
    if (yes(subject['НедобПост'])) dangers.push('В реестре недобросовестных поставщиков');
    if (yes(subject['Санкции'])) dangers.push('В санкционных списках');
    if (yes(subject['НелегалФин'])) dangers.push('Признаки нелегальной деятельности на финансовом рынке (ЦБ)');
    if (list(subject['ЕФРСБ']).length > 0) dangers.push('Есть сообщения в реестре банкротств (ЕФРСБ)');
    if (list(subject['Руковод']).some((person) => yes(person['Недост']))) {
      dangers.push('Сведения о руководителе признаны недостоверными');
    }

    if (massAddress) flags.push('Адрес массовой регистрации');
    if (yes(subject['МассРуковод'])) flags.push('Массовый руководитель');
    if (yes(subject['МассУчред'])) flags.push('Массовый учредитель');
  }

  const fullName = str(subject['НаимПолн']);
  const shortName = str(subject['НаимСокр']);
  const personName = str(subject['ФИО']);

  return {
    inn,
    kind,
    name: shortName ?? fullName ?? (personName ? `ИП ${personName}` : inn),
    fullName,
    ogrn: str(subject['ОГРН']) ?? str(subject['ОГРНИП']),
    status,
    active: Boolean(status) && !inactiveStatus(status) && !liquidation?.date,
    liquidation,
    registeredAt: str(subject['ДатаРег']),
    region: str(rec(subject['Регион'])?.['Наим']),
    address: str(address?.['АдресРФ']) ?? str(subject['НасПункт']),
    okved: okved ? [str(okved['Код']), str(okved['Наим'])].filter(Boolean).join(' ') : undefined,
    employees: num(subject['СЧР']),
    taxDebt: num(taxes?.['СумНедоим']),
    flags,
    dangers,
    reliability: readReliability(raw.reliability),
    legalCases: readLegalCases(raw.legalCases, now),
    enforcements: readEnforcements(raw.enforcements),
    finances: kind === 'company' ? readFinances(raw.finances) : undefined
  };
}

export function verdictOf(summary: CounterpartySummary, now: Date = new Date()): CounterpartyVerdictResult {
  const risks: string[] = [];
  const attention: string[] = [];

  if (!summary.active) {
    risks.push(
      [summary.status ?? 'Не действует', summary.liquidation?.date ? `с ${summary.liquidation.date}` : '']
        .filter(Boolean)
        .join(' ')
    );
  }

  risks.push(...summary.dangers);

  if (summary.enforcements.debtLeft >= BAILIFF_DEBT_RISK) {
    risks.push(`Долг у судебных приставов ${money(summary.enforcements.debtLeft)}`);
  } else if (summary.enforcements.count > 0) {
    attention.push(`Исполнительные производства: ${summary.enforcements.count}`);
  }

  const reliability = summary.reliability;

  if (!reliability) {
    attention.push('Нет оценки надёжности');
  } else {
    if (reliability.nominal?.level === 3) risks.push('Высокий риск номинальности');
    if (reliability.nominal?.level === 2) attention.push('Средний риск номинальности');
    if (reliability.financial && reliability.financial.level >= 4) {
      risks.push(`Финансовые риски: ${reliability.financial.text ?? `уровень ${reliability.financial.level}`}`);
    }
    if (reliability.financial?.level === 3) attention.push('Заметные финансовые риски');
  }

  if (summary.legalCases.last12Months > 0) {
    attention.push(`Арбитраж: ответчик в ${summary.legalCases.last12Months} делах за 12 месяцев`);
  }

  const age = daysBetween(summary.registeredAt, now);

  if (age !== undefined && age < 365) {
    attention.push('Зарегистрирована меньше года назад');
  }

  attention.push(...summary.flags);

  if (summary.taxDebt && summary.taxDebt > 0) {
    attention.push(`Налоговая недоимка ${money(summary.taxDebt)}`);
  }

  if (risks.length > 0) {
    return { verdict: 'risk', reasons: [...risks, ...attention] };
  }

  return attention.length > 0 ? { verdict: 'attention', reasons: attention } : { verdict: 'ok', reasons: [] };
}
