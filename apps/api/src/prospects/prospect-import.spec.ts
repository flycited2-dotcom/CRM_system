import {
  companyFingerprint,
  draftProposal,
  isValidInn,
  parseCsv,
  parseProspect,
  scoreProspect,
  siteDomain
} from './prospect-import';

describe('parseProspect', () => {
  it('maps an agent record and keeps it in the "new" status when it has evidence', () => {
    const outcome = parseProspect({
      external_id: 'radar-2026-11-14-001',
      company: 'ООО «Ромашка-Сервис»',
      inn: '7707083893',
      website: 'https://www.romashka.ru/about',
      country: 'Россия',
      city: 'Казань',
      sector: 'Сервисный центр',
      problem: 'Заявки клиентов принимают вручную по телефону и теряют часть обращений',
      evidence_url: 'https://hh.ru/vacancy/123',
      evidence_note: 'В вакансии диспетчера: «обработка 200 заявок в день вручную в Excel»',
      email: 'Info@Romashka.ru',
      phone: '8 (843) 000-00-00',
      extra_field: 'kept in payload'
    });

    expect(outcome.ok).toBe(true);

    if (!outcome.ok) {
      return;
    }

    expect(outcome.prospect).toMatchObject({
      externalId: 'radar-2026-11-14-001',
      company: 'ООО «Ромашка-Сервис»',
      inn: '7707083893',
      website: 'https://www.romashka.ru/about',
      domain: 'romashka.ru',
      country: 'Россия',
      city: 'Казань',
      contactEmail: 'info@romashka.ru',
      contactPhone: '+78430000000',
      consentStatus: 'unknown',
      status: 'new'
    });
    expect(outcome.prospect.reviewReason).toBeUndefined();
    expect(outcome.prospect.score).toBeGreaterThanOrEqual(60);
    expect(outcome.prospect.payloadJson).toEqual({ extra_field: 'kept in payload' });
  });

  it('accepts Russian column names from a CSV export', () => {
    const outcome = parseProspect({
      Компания: 'ИП Петров',
      Город: 'Минск',
      Страна: 'Беларусь',
      Сайт: 'petrov.by',
      Проблема: 'Ведут остатки склада в тетради',
      Ссылка: 'https://petrov.by/news/1',
      Доказательство: 'Новость компании о ручном учёте склада'
    });

    expect(outcome.ok).toBe(true);

    if (outcome.ok) {
      expect(outcome.prospect).toMatchObject({
        company: 'ИП Петров',
        city: 'Минск',
        country: 'Беларусь',
        website: 'https://petrov.by',
        domain: 'petrov.by',
        status: 'new'
      });
    }
  });

  it('sends a record without evidence to manual review and says why', () => {
    const outcome = parseProspect({ company: 'Компания без доказательства', problem: 'Нужна CRM' });

    expect(outcome.ok).toBe(true);

    if (outcome.ok) {
      expect(outcome.prospect.status).toBe('review');
      expect(outcome.prospect.reviewReason).toContain('Нет ссылки на доказательство');
    }
  });

  it('sends a record with a broken evidence link or a wrong INN to review', () => {
    const outcome = parseProspect({
      company: 'Компания',
      inn: '1234567890',
      problem: 'Ручная обработка заказов и прайсов',
      evidence_url: 'javascript:alert(1)'
    });

    expect(outcome.ok).toBe(true);

    if (outcome.ok) {
      expect(outcome.prospect.status).toBe('review');
      expect(outcome.prospect.evidenceUrl).toBeUndefined();
      expect(outcome.prospect.inn).toBeUndefined();
      expect(outcome.prospect.reviewReason).toContain('Ссылка на доказательство некорректна');
      expect(outcome.prospect.reviewReason).toContain('ИНН не прошёл проверку');
      expect(outcome.prospect.payloadJson).toMatchObject({ rejectedInn: '1234567890' });
    }
  });

  it('never takes consent from the source: opted_in becomes unknown', () => {
    const outcome = parseProspect({
      company: 'Компания',
      consent_status: 'opted_in',
      evidence_url: 'https://example.org/a',
      problem: 'Ручной учёт заявок'
    });

    expect(outcome.ok).toBe(true);

    if (outcome.ok) {
      expect(outcome.prospect.consentStatus).toBe('unknown');
      expect(outcome.prospect.payloadJson).toMatchObject({ claimedConsent: 'opted_in' });
    }
  });

  it('keeps a refusal from the source', () => {
    const outcome = parseProspect({ company: 'Компания', consent: 'not_allowed' });

    expect(outcome.ok && outcome.prospect.consentStatus).toBe('not_allowed');
  });

  it('rejects a record without a company name', () => {
    expect(parseProspect({ city: 'Москва' })).toEqual({
      ok: false,
      error: 'Не указано название компании'
    });
    expect(parseProspect('not an object')).toEqual({ ok: false, error: 'Ожидается объект' });
  });
});

describe('companyFingerprint', () => {
  it('ignores legal form, quotes, case and spacing', () => {
    expect(companyFingerprint('ООО «Ромашка»', 'Россия', 'Казань')).toBe(
      companyFingerprint('Ромашка ', 'россия', 'казань')
    );
    expect(companyFingerprint('"Ромашка" ООО', 'Россия', 'Казань')).toBe(
      companyFingerprint('ромашка', 'Россия', 'Казань')
    );
  });

  it('tells companies in different cities apart', () => {
    expect(companyFingerprint('Ромашка', 'Россия', 'Казань')).not.toBe(
      companyFingerprint('Ромашка', 'Россия', 'Москва')
    );
  });
});

describe('siteDomain', () => {
  it('extracts the host without www', () => {
    expect(siteDomain('https://WWW.Example.ru/page?x=1')).toBe('example.ru');
    expect(siteDomain(undefined)).toBeUndefined();
  });
});

describe('isValidInn', () => {
  it('checks the control digits of 10- and 12-digit numbers', () => {
    expect(isValidInn('7707083893')).toBe(true);
    expect(isValidInn('500100732259')).toBe(true);
    expect(isValidInn('7707083894')).toBe(false);
    expect(isValidInn('12345')).toBe(false);
  });
});

describe('scoreProspect', () => {
  it('is zero for an empty record and explains a filled one', () => {
    expect(scoreProspect({}).score).toBe(0);

    const filled = scoreProspect({
      evidenceUrl: 'https://example.org',
      evidenceNote: 'Подробное описание того, что найдено в источнике',
      problem: 'Ручная обработка заявок и заказов клиентов в Excel',
      website: 'https://example.org',
      contactEmail: 'info@example.org'
    });

    expect(filled.score).toBeGreaterThan(60);
    expect(filled.score).toBeLessThanOrEqual(100);
    expect(filled.reason).toContain('ссылка и описание доказательства');
  });
});

describe('parseCsv', () => {
  it('reads quoted fields with commas, quotes and line breaks', () => {
    const rows = parseCsv('\uFEFFcompany,problem\r\n"Ромашка, ООО","Сказали ""нужна CRM""\nсрочно"\nЛютик,\n');

    expect(rows).toEqual([
      { company: 'Ромашка, ООО', problem: 'Сказали "нужна CRM"\nсрочно' },
      { company: 'Лютик', problem: '' }
    ]);
  });

  it('understands semicolon-separated files saved by Excel', () => {
    expect(parseCsv('Компания;Город\nРомашка;Казань\n')).toEqual([
      { Компания: 'Ромашка', Город: 'Казань' }
    ]);
  });
});

describe('draftProposal', () => {
  it('builds a draft that is marked as not to be sent', () => {
    const draft = draftProposal({ company: 'Ромашка', problem: 'ручной учёт заявок' });

    expect(draft).toContain('Ромашка');
    expect(draft).toContain('ручной учёт заявок');
    expect(draft).toContain('не отправлять');
  });
});
