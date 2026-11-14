import { CounterpartyScheduler } from './counterparty.scheduler';

describe('CounterpartyScheduler', () => {
  const prisma = {
    tender: { findMany: jest.fn(), update: jest.fn() },
    prospect: { findMany: jest.fn() },
    client: { findMany: jest.fn() },
    counterpartyCheck: { findMany: jest.fn() }
  };
  const service = {
    isConfigured: jest.fn(),
    requestsToday: jest.fn(),
    check: jest.fn(),
    searchByName: jest.fn()
  };
  const config = { get: jest.fn() };
  const scheduler = new CounterpartyScheduler(prisma as never, service as never, config as never);
  const now = new Date('2026-11-15T10:00:00Z');

  const tenderInWork = { id: 'tender-1', customerInn: '7707083893' };
  const tenderWithoutInn = { id: 'tender-2', customerName: 'ГБУЗ Городская больница № 1' };

  beforeEach(() => {
    jest.clearAllMocks();
    service.isConfigured.mockReturnValue(true);
    service.requestsToday.mockResolvedValue(0);
    service.check.mockResolvedValue({ requestsUsed: 5 });
    service.searchByName.mockResolvedValue([{ inn: '7707083893', name: 'ГБУЗ ГБ № 1' }]);
    config.get.mockReturnValue(undefined);
    prisma.tender.findMany.mockImplementation(({ where }) =>
      Promise.resolve(where.customerInn === null ? [tenderWithoutInn] : [tenderInWork])
    );
    prisma.prospect.findMany.mockResolvedValue([]);
    prisma.client.findMany.mockResolvedValue([]);
    prisma.counterpartyCheck.findMany.mockResolvedValue([]);
  });

  it('checks the customer of a tender taken into work', async () => {
    await expect(scheduler.runOnce(now)).resolves.toMatchObject({ checked: 1 });
    expect(service.check).toHaveBeenCalledWith('7707083893', {
      trigger: 'tender',
      entityType: 'tender',
      entityId: 'tender-1'
    });
  });

  it('takes only tenders in work: found and closed statuses are left out', async () => {
    await scheduler.runOnce(now);

    expect(prisma.tender.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: ['found', 'lost', 'declined', 'not_held', 'missed'] },
          deletedAt: null
        })
      })
    );
  });

  it('spends nothing once the daily budget for automatic checks is used up', async () => {
    service.requestsToday.mockResolvedValue(57);

    await expect(scheduler.runOnce(now)).resolves.toEqual({ checked: 0, searched: 0 });
    expect(service.check).not.toHaveBeenCalled();
    expect(service.searchByName).not.toHaveBeenCalled();
  });

  it('respects a budget set in the environment', async () => {
    config.get.mockReturnValue('200');
    service.requestsToday.mockResolvedValue(150);

    await expect(scheduler.runOnce(now)).resolves.toMatchObject({ checked: 1 });
  });

  it('does nothing when the check is not set up', async () => {
    service.isConfigured.mockReturnValue(false);

    await expect(scheduler.runOnce(now)).resolves.toEqual({ checked: 0, searched: 0 });
    expect(prisma.tender.findMany).not.toHaveBeenCalled();
  });

  it('skips an INN with a fresh check and one that failed less than 6 hours ago', async () => {
    prisma.prospect.findMany.mockResolvedValue([{ id: 'prospect-1', inn: '500100732259' }]);
    prisma.counterpartyCheck.findMany.mockResolvedValue([
      { inn: '7707083893', verdict: 'ok', checkedAt: new Date('2026-11-01T00:00:00Z') },
      { inn: '500100732259', verdict: 'error', checkedAt: new Date('2026-11-15T08:00:00Z') }
    ]);

    await expect(scheduler.runOnce(now)).resolves.toMatchObject({ checked: 0 });
    expect(service.check).not.toHaveBeenCalled();
  });

  it('finds candidates for a tender customer without an INN and stores them for a person to choose', async () => {
    await expect(scheduler.runOnce(now)).resolves.toMatchObject({ searched: 1 });
    expect(service.searchByName).toHaveBeenCalledWith('ГБУЗ Городская больница № 1');
    expect(prisma.tender.update).toHaveBeenCalledWith({
      where: { id: 'tender-2' },
      data: {
        customerInnCandidates: [{ inn: '7707083893', name: 'ГБУЗ ГБ № 1' }],
        customerInnSearchedAt: now
      }
    });
  });

  it('checks a prospect in a qualified status and a new client', async () => {
    prisma.tender.findMany.mockResolvedValue([]);
    prisma.prospect.findMany.mockResolvedValue([{ id: 'prospect-1', inn: '500100732259' }]);
    prisma.client.findMany.mockResolvedValue([{ id: 'client-1', inn: '7707083893' }]);

    await expect(scheduler.runOnce(now)).resolves.toMatchObject({ checked: 2 });
    expect(prisma.prospect.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ['qualified', 'contact_approved', 'in_progress'] } })
      })
    );
    expect(service.check).toHaveBeenCalledWith('500100732259', expect.objectContaining({ trigger: 'prospect' }));
    expect(service.check).toHaveBeenCalledWith('7707083893', expect.objectContaining({ trigger: 'client' }));
  });
});
