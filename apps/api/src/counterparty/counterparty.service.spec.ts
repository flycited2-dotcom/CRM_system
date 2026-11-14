import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { CounterpartyService } from './counterparty.service';

describe('CounterpartyService', () => {
  const prisma = {
    counterpartyCheck: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      aggregate: jest.fn()
    },
    tender: { count: jest.fn() },
    client: { findFirst: jest.fn() }
  };
  const auditService = { log: jest.fn().mockResolvedValue({ id: 'log-1' }) };
  const checko = { isConfigured: jest.fn(), get: jest.fn() };
  const service = new CounterpartyService(prisma as never, auditService as never, checko as never);

  const company = {
    НаимСокр: 'ООО «Чистая»',
    ОГРН: '1027700132195',
    ДатаРег: '2015-03-01',
    Статус: { Наим: 'Действует' }
  };

  beforeEach(() => {
    jest.clearAllMocks();
    checko.isConfigured.mockReturnValue(true);
    prisma.counterpartyCheck.create.mockImplementation(({ data }) => Promise.resolve({ id: 'check-1', ...data }));
    checko.get.mockImplementation((method: string) =>
      Promise.resolve({
        ok: true,
        requests: 1,
        data:
          method === 'company'
            ? company
            : method === 'reliability'
              ? { Баланс: { Полож: 90, ТрВним: 10, Негатив: 0 }, Факторы: [] }
              : method === 'finances'
                ? {}
                : { Записи: [] }
      })
    );
  });

  it('returns a fresh stored check without spending requests', async () => {
    const fresh = { id: 'old', inn: '7707083893', verdict: 'ok', checkedAt: new Date() };
    prisma.counterpartyCheck.findFirst.mockResolvedValue(fresh);

    await expect(service.check('7707083893', { trigger: 'manual' })).resolves.toBe(fresh);
    expect(checko.get).not.toHaveBeenCalled();
    expect(prisma.counterpartyCheck.create).not.toHaveBeenCalled();
  });

  it('force runs a new check of a company: five requests, verdict and summary stored', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue({ id: 'old', verdict: 'ok', checkedAt: new Date() });

    const check = await service.check('7707083893', { trigger: 'manual', force: true, actorId: 'user-1' });

    expect(checko.get.mock.calls.map(([method]) => method)).toEqual([
      'company',
      'reliability',
      'legal-cases',
      'enforcements',
      'finances'
    ]);
    expect(checko.get).toHaveBeenCalledWith(
      'legal-cases',
      expect.objectContaining({ inn: '7707083893', role: 'defendant', actual: 'true' })
    );
    expect(check).toMatchObject({
      inn: '7707083893',
      kind: 'company',
      name: 'ООО «Чистая»',
      verdict: 'ok',
      requestsUsed: 5,
      trigger: 'manual',
      checkedById: 'user-1'
    });
    expect(auditService.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'counterparty.check' }));
  });

  it('an entrepreneur takes three requests', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);
    checko.get.mockImplementation((method: string) =>
      Promise.resolve({
        ok: true,
        requests: 1,
        data: method === 'entrepreneur' ? { ФИО: 'Иванов И. И.', Статус: { Наим: 'Действующий' } } : { Записи: [] }
      })
    );

    const check = await service.check('500100732259', { trigger: 'client' });

    expect(checko.get.mock.calls.map(([method]) => method)).toEqual(['entrepreneur', 'reliability', 'legal-cases']);
    expect(check).toMatchObject({ kind: 'entrepreneur', requestsUsed: 3 });
  });

  it('rejects an INN with wrong control digits before any request', async () => {
    await expect(service.check('7707083890', { trigger: 'manual' })).rejects.toBeInstanceOf(BadRequestException);
    expect(checko.get).not.toHaveBeenCalled();
  });

  it('says the check is not set up when there is no key', async () => {
    checko.isConfigured.mockReturnValue(false);

    await expect(service.check('7707083893', { trigger: 'manual' })).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
  });

  it('a company Checko does not know is stored as not_found after one request', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);
    checko.get.mockResolvedValue({ ok: false, notFound: true, requests: 1, message: 'Организация не найдена' });

    const check = await service.check('7707083893', { trigger: 'manual' });

    expect(checko.get).toHaveBeenCalledTimes(1);
    expect(check).toMatchObject({ verdict: 'not_found', requestsUsed: 1 });
  });

  it('a failed request is stored as an error and the stored text never holds the key', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);
    checko.get.mockResolvedValue({ ok: false, requests: 0, message: 'HTTP 403: неверный ключ' });

    const check = await service.check('7707083893', { trigger: 'tender', entityType: 'tender', entityId: 't-1' });

    expect(check).toMatchObject({ verdict: 'error', error: 'HTTP 403: неверный ключ', entityId: 't-1' });
  });

  it('two checks of one INN at the same time make one set of requests', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);

    const [first, second] = await Promise.all([
      service.check('7707083893', { trigger: 'manual' }),
      service.check('7707083893', { trigger: 'tender' })
    ]);

    expect(first).toBe(second);
    expect(checko.get).toHaveBeenCalledTimes(5);
  });

  it('a failed secondary method leaves the rest of the summary', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);
    checko.get.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'company'
          ? { ok: true, requests: 1, data: company }
          : method === 'reliability'
            ? { ok: false, requests: 0, message: 'timeout' }
            : { ok: true, requests: 1, data: { Записи: [] } }
      )
    );

    const check = await service.check('7707083893', { trigger: 'manual' });

    expect(check).toMatchObject({ verdict: 'attention', requestsUsed: 4 });
    expect(check.reasonsJson).toContain('Нет оценки надёжности');
  });

  it('a company whose court or bailiff data did not arrive is never reported as clean', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);
    checko.get.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'enforcements'
          ? { ok: false, requests: 0, message: 'timeout' }
          : {
              ok: true,
              requests: 1,
              data:
                method === 'company'
                  ? company
                  : method === 'reliability'
                    ? { Баланс: { Полож: 90, ТрВним: 10, Негатив: 0 }, Факторы: [] }
                    : { Записи: [] }
            }
      )
    );

    const check = await service.check('7707083893', { trigger: 'manual' });

    expect(check.verdict).toBe('attention');
    expect(check.reasonsJson).toContain('Не получены данные: исполнительные производства');
  });

  it('"nothing found" for courts or bailiffs means no records, not missing data', async () => {
    prisma.counterpartyCheck.findFirst.mockResolvedValue(null);
    checko.get.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'company'
          ? { ok: true, requests: 1, data: company }
          : method === 'reliability'
            ? { ok: true, requests: 1, data: { Баланс: { Полож: 90, ТрВним: 10, Негатив: 0 }, Факторы: [] } }
            : { ok: false, notFound: true, requests: 1, message: 'Записи не найдены' }
      )
    );

    const check = await service.check('7707083893', { trigger: 'manual' });

    expect(check).toMatchObject({ verdict: 'ok', reasonsJson: [] });
  });

  it('counts automatic requests since midnight Moscow time, tender name searches included', async () => {
    prisma.counterpartyCheck.aggregate.mockResolvedValue({ _sum: { requestsUsed: 12 } });
    prisma.tender.count.mockResolvedValue(3);

    await expect(service.requestsToday('auto', new Date('2026-11-15T10:00:00Z'))).resolves.toBe(15);
    expect(prisma.counterpartyCheck.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { checkedAt: { gte: new Date('2026-11-14T21:00:00Z') }, trigger: { not: 'manual' } }
      })
    );
  });
});
