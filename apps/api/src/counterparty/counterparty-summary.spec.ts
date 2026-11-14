import { buildSummary, verdictOf, type CheckoRaw } from './counterparty-summary';

const NOW = new Date('2026-11-15T12:00:00Z');

function activeCompany(overrides: Record<string, unknown> = {}) {
  return {
    ОГРН: '1027700132195',
    ИНН: '7707083893',
    НаимСокр: 'ООО «Чистая»',
    НаимПолн: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ «ЧИСТАЯ»',
    ДатаРег: '2015-03-01',
    Статус: { Код: '001', Наим: 'Действует' },
    Регион: { Код: '16', Наим: 'Республика Татарстан' },
    ЮрАдрес: { АдресРФ: 'г. Казань, ул. Примерная, д. 1', Недост: false, МассАдрес: [] },
    ОКВЭД: { Код: '62.01', Наим: 'Разработка компьютерного программного обеспечения' },
    СЧР: 12,
    Налоги: { СумНедоим: 0 },
    ЕФРСБ: [],
    НедобПост: false,
    ДисквЛица: false,
    МассРуковод: false,
    МассУчред: false,
    Санкции: false,
    ...overrides
  };
}

const goodReliability = {
  Масштаб: 40,
  Номинальность: { Уровень: 1, Наим: 'Риск не выявлен' },
  ФинРиски: { Уровень: 1, Наим: 'Риски не выявлены' },
  Баланс: { Полож: 80, ТрВним: 20, Негатив: 0 },
  Факторы: [
    { Код: 'P1', Тип: 'Полож', Вес: 1, Текст: 'Компания давно работает' },
    { Код: 'A1', Тип: 'ТрВним', Вес: 0.5, Текст: 'Небольшая численность' }
  ]
};

function clean(): CheckoRaw {
  return {
    company: activeCompany(),
    reliability: goodReliability,
    legalCases: { ЗапВсего: 0, ОбщСуммИск: 0, Записи: [] },
    enforcements: { Записи: [] },
    finances: {
      '2023': { '2110': 1000000, '2400': 100000 },
      '2024': { '2110': 2000000, '2400': 150000 },
      '2025': { '2110': 3000000, '2400': -50000 },
      '2022': { '2110': 500000, '2400': 10000 }
    }
  };
}

describe('counterparty summary', () => {
  it('a clean active company is ok', () => {
    const summary = buildSummary('7707083893', clean(), NOW);

    expect(summary.kind).toBe('company');
    expect(summary.name).toBe('ООО «Чистая»');
    expect(summary.active).toBe(true);
    expect(summary.reliability?.positive).toEqual(['Компания давно работает']);
    expect(verdictOf(summary, NOW)).toEqual({ verdict: 'ok', reasons: [] });
  });

  it('takes revenue and profit of the last three years from lines 2110 and 2400', () => {
    const summary = buildSummary('7707083893', clean(), NOW);

    expect(summary.finances).toEqual([
      { year: 2025, revenue: 3000000, profit: -50000 },
      { year: 2024, revenue: 2000000, profit: 150000 },
      { year: 2023, revenue: 1000000, profit: 100000 }
    ]);
  });

  it('a liquidated company is a risk with the reason', () => {
    const raw = clean();
    raw.company = activeCompany({
      Статус: { Код: '101', Наим: 'Ликвидирована' },
      Ликвид: { Дата: '2025-01-10', Наим: 'Исключение из ЕГРЮЛ' }
    });
    const result = verdictOf(buildSummary('7707083893', raw, NOW), NOW);

    expect(result.verdict).toBe('risk');
    expect(result.reasons.join(' ')).toContain('Ликвидирована');
  });

  it('a defendant in an arbitration case filed within 12 months needs attention', () => {
    const raw = clean();
    raw.legalCases = {
      ЗапВсего: 1,
      ОбщСуммИск: 250000,
      Записи: [
        {
          Номер: 'А65-1/2026',
          Дата: '2026-06-01',
          Суд: 'АС Республики Татарстан',
          СуммИск: 250000,
          СтрКАД: 'https://kad.arbitr.ru/Card/1',
          Ист: [{ Наим: 'ООО Истец' }]
        }
      ]
    };
    const summary = buildSummary('7707083893', raw, NOW);
    const result = verdictOf(summary, NOW);

    expect(summary.legalCases.last12Months).toBe(1);
    expect(summary.legalCases.items[0]).toMatchObject({ number: 'А65-1/2026', plaintiff: 'ООО Истец' });
    expect(result.verdict).toBe('attention');
    expect(result.reasons.join(' ')).toContain('ответчик');
  });

  it('a debt left with bailiffs of 150 000 is a risk', () => {
    const raw = clean();
    raw.enforcements = {
      Записи: [{ ИспПрНомер: '1/26/16000-ИП', ИспПрДата: '2026-02-01', ПредмИсп: 'Задолженность', СумДолг: 200000, ОстЗадолж: 150000 }]
    };
    const summary = buildSummary('7707083893', raw, NOW);

    expect(summary.enforcements).toMatchObject({ count: 1, debtLeft: 150000 });
    expect(verdictOf(summary, NOW).verdict).toBe('risk');
  });

  it('an entrepreneur without enforcements and finances does not break', () => {
    const raw: CheckoRaw = {
      entrepreneur: {
        ОГРНИП: '304500116000157',
        ИНН: '500100732259',
        ФИО: 'Иванов Иван Иванович',
        ДатаРег: '2010-01-01',
        Статус: { Код: '1', Наим: 'Действующий' },
        Регион: { Код: '50', Наим: 'Московская область' }
      },
      reliability: { Баланс: { Полож: 70, ТрВним: 30, Негатив: 0 }, Факторы: [] },
      legalCases: { ЗапВсего: 0, Записи: [] }
    };
    const summary = buildSummary('500100732259', raw, NOW);

    expect(summary.kind).toBe('entrepreneur');
    expect(summary.name).toBe('ИП Иванов Иван Иванович');
    expect(summary.enforcements).toEqual({ count: 0, debtLeft: 0, items: [] });
    expect(summary.finances).toBeUndefined();
    expect(verdictOf(summary, NOW).verdict).toBe('ok');
  });

  it('missing reliability data is never reported as ok', () => {
    const raw = clean();
    raw.reliability = undefined;

    expect(verdictOf(buildSummary('7707083893', raw, NOW), NOW).verdict).toBe('attention');
  });

  it('young company, mass address and tax debt need attention', () => {
    const raw = clean();
    raw.company = activeCompany({
      ДатаРег: '2026-05-01',
      ЮрАдрес: { АдресРФ: 'г. Москва', МассАдрес: ['1', '2'] },
      Налоги: { СумНедоим: 5000 }
    });
    const result = verdictOf(buildSummary('7707083893', raw, NOW), NOW);

    expect(result.verdict).toBe('attention');
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining('меньше года'),
        expect.stringContaining('массов'),
        expect.stringContaining('недоимка')
      ])
    );
  });

  it('unreliable data, bad supplier register and high nominal risk are risks', () => {
    const raw = clean();
    raw.company = activeCompany({ ЮрАдрес: { АдресРФ: 'г. Москва', Недост: true }, НедобПост: true });
    raw.reliability = { ...goodReliability, Номинальность: { Уровень: 3, Наим: 'Высокий риск' } };
    const result = verdictOf(buildSummary('7707083893', raw, NOW), NOW);

    expect(result.verdict).toBe('risk');
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining('недостовер'),
        expect.stringContaining('недобросовестных'),
        expect.stringContaining('номинальн')
      ])
    );
  });
});
