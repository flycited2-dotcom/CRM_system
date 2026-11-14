import { BadRequestException } from '@nestjs/common';
import { companyFingerprint } from './prospect-import';
import { ProspectsService } from './prospects.service';

describe('ProspectsService', () => {
  const prisma = {
    prospect: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn()
    },
    client: { create: jest.fn() },
    clientContact: { createMany: jest.fn() },
    $transaction: jest.fn()
  };
  const auditService = { log: jest.fn().mockResolvedValue({ id: 'log-1' }) };
  const actor = {
    id: 'user-1',
    email: 'owner@example.com',
    fullName: 'Owner',
    role: 'owner',
    roleName: 'Собственник',
    permissions: []
  };
  const context = { ipAddress: '127.0.0.1', userAgent: 'jest' };
  const integration = { id: 'integration-1', code: 'jaxgo-radar', type: 'agent' };
  const service = new ProspectsService(prisma as never, auditService as never);

  const goodRecord = {
    external_id: 'radar-1',
    company: 'ООО «Ромашка»',
    inn: '7707083893',
    website: 'https://romashka.ru',
    city: 'Казань',
    problem: 'Заявки клиентов принимают вручную и теряют часть обращений',
    evidence_url: 'https://hh.ru/vacancy/1',
    evidence_note: 'Вакансия диспетчера: ручная обработка заявок в Excel'
  };

  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: 'prospect-1',
    deletedAt: null,
    integrationId: 'integration-1',
    externalId: 'radar-1',
    inn: null,
    website: null,
    domain: null,
    city: 'Казань',
    sector: null,
    problem: null,
    evidenceUrl: null,
    evidenceNote: null,
    contactEmail: null,
    contactPhone: null,
    consentStatus: 'unknown',
    fingerprint: companyFingerprint('Ромашка', 'Россия', 'Казань'),
    ...overrides
  });

  beforeEach(() => {
    jest.clearAllMocks();
    auditService.log.mockResolvedValue({ id: 'log-1' });
    prisma.$transaction.mockImplementation((callback: (tx: typeof prisma) => unknown) => callback(prisma));
  });

  describe('importItems', () => {
    it('creates a new prospect with the integration as its source', async () => {
      prisma.prospect.findMany.mockResolvedValue([]);
      prisma.prospect.create.mockResolvedValue({ id: 'prospect-1' });

      const result = await service.importItems([goodRecord], { integration: integration as never });

      expect(result).toEqual({ created: 1, updated: 0, skipped: 0, sentToReview: 0, errors: [] });
      expect(prisma.prospect.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            company: 'ООО «Ромашка»',
            source: 'jaxgo-radar',
            integrationId: 'integration-1',
            externalId: 'radar-1',
            status: 'new',
            consentStatus: 'unknown',
            domain: 'romashka.ru'
          })
        })
      );
    });

    it('counts records sent to manual review and rejects records without a company', async () => {
      prisma.prospect.findMany.mockResolvedValue([]);
      prisma.prospect.create.mockResolvedValue({ id: 'prospect-2' });

      const result = await service.importItems(
        [{ company: 'Без доказательства' }, { city: 'Москва' }],
        { integration: integration as never }
      );

      expect(result.created).toBe(1);
      expect(result.sentToReview).toBe(1);
      expect(result.errors).toEqual([{ index: 1, error: 'Не указано название компании' }]);
    });

    it('fills only empty fields of a known company and keeps its status', async () => {
      prisma.prospect.findMany.mockResolvedValue([stored({ problem: 'Описание, которое поправил человек' })]);

      const result = await service.importItems([goodRecord], { integration: integration as never });

      expect(result.updated).toBe(1);
      expect(prisma.prospect.create).not.toHaveBeenCalled();

      const data = prisma.prospect.update.mock.calls[0][0].data;

      expect(data).toMatchObject({ inn: '7707083893', domain: 'romashka.ru', evidenceUrl: 'https://hh.ru/vacancy/1' });
      expect(data).not.toHaveProperty('problem');
      expect(data).not.toHaveProperty('status');
      expect(data.lastSeenAt).toBeInstanceOf(Date);
    });

    it('recognises the same company by INN from another source', async () => {
      prisma.prospect.findMany.mockResolvedValue([
        stored({ id: 'by-inn', integrationId: 'other', externalId: 'x', inn: '7707083893', fingerprint: 'other' })
      ]);

      await service.importItems([{ ...goodRecord, company: 'Romashka LLC' }], { integration: integration as never });

      expect(prisma.prospect.update.mock.calls[0][0].where).toEqual({ id: 'by-inn' });
    });

    it('does not bring back a company deleted in the CRM', async () => {
      prisma.prospect.findMany.mockResolvedValue([stored({ deletedAt: new Date() })]);

      const result = await service.importItems([goodRecord], { integration: integration as never });

      expect(result.skipped).toBe(1);
      expect(prisma.prospect.update).not.toHaveBeenCalled();
      expect(prisma.prospect.create).not.toHaveBeenCalled();
    });

    it('treats a repeated delivery with nothing new as skipped', async () => {
      prisma.prospect.findMany.mockResolvedValue([
        stored({
          inn: '7707083893',
          website: 'https://romashka.ru',
          domain: 'romashka.ru',
          problem: goodRecord.problem,
          evidenceUrl: goodRecord.evidence_url,
          evidenceNote: goodRecord.evidence_note
        })
      ]);

      const result = await service.importItems([goodRecord], { integration: integration as never });

      expect(result).toMatchObject({ created: 0, updated: 0, skipped: 1 });
      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('ignores a source id in a manual import', async () => {
      prisma.prospect.findMany.mockResolvedValue([]);
      prisma.prospect.create.mockResolvedValue({ id: 'prospect-3' });

      await service.importItems([goodRecord], { actor, context });

      expect(prisma.prospect.create.mock.calls[0][0].data).toMatchObject({
        source: 'manual',
        externalId: undefined,
        createdBy: 'user-1'
      });
    });
  });

  describe('changeStatus', () => {
    it('refuses contact without a recorded consent basis', async () => {
      prisma.prospect.findFirst.mockResolvedValue({ id: 'p', status: 'qualified', consentStatus: 'unknown' });

      await expect(
        service.changeStatus('p', { status: 'contact_approved' } as never, actor, context)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.prospect.update).not.toHaveBeenCalled();
    });

    it('allows contact once consent and its basis are recorded', async () => {
      prisma.prospect.findFirst.mockResolvedValue({
        id: 'p',
        status: 'qualified',
        consentStatus: 'opted_in',
        consentBasis: 'Сами оставили заявку на сайте 14.11'
      });
      prisma.prospect.update.mockResolvedValue({ id: 'p', status: 'contact_approved' });

      await service.changeStatus('p', { status: 'contact_approved' } as never, actor, context);

      expect(prisma.prospect.update.mock.calls[0][0].data).toMatchObject({
        status: 'contact_approved',
        reviewReason: null
      });
    });
  });

  describe('setConsent', () => {
    it('requires the basis for consent', async () => {
      prisma.prospect.findFirst.mockResolvedValue({ id: 'p', status: 'qualified', consentStatus: 'unknown' });

      await expect(
        service.setConsent('p', { consentStatus: 'opted_in' } as never, actor, context)
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('moves a company back to "qualified" when consent is withdrawn', async () => {
      prisma.prospect.findFirst.mockResolvedValue({
        id: 'p',
        status: 'contact_approved',
        consentStatus: 'opted_in',
        consentBasis: 'Письмо от директора'
      });
      prisma.prospect.update.mockResolvedValue({ id: 'p', status: 'qualified' });

      await service.setConsent('p', { consentStatus: 'not_allowed' } as never, actor, context);

      expect(prisma.prospect.update.mock.calls[0][0].data).toMatchObject({
        consentStatus: 'not_allowed',
        consentBasis: null,
        status: 'qualified'
      });
    });
  });

  describe('createClient', () => {
    it('is not allowed before contact is approved', async () => {
      prisma.prospect.findFirst.mockResolvedValue({ id: 'p', status: 'qualified', clientId: null });

      await expect(service.createClient('p', actor, context)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('creates a company client with the general contacts and links it', async () => {
      prisma.prospect.findFirst.mockResolvedValue({
        id: 'p',
        status: 'in_progress',
        clientId: null,
        company: 'Ромашка',
        inn: '7707083893',
        city: 'Казань',
        source: 'jaxgo-radar',
        responsibleUserId: null,
        website: 'https://romashka.ru',
        problem: 'Ручной учёт заявок',
        contactEmail: 'info@romashka.ru',
        contactPhone: null
      });
      prisma.client.create.mockResolvedValue({ id: 'client-1' });
      prisma.prospect.update.mockResolvedValue({ id: 'p', clientId: 'client-1' });

      await service.createClient('p', actor, context);

      expect(prisma.client.create.mock.calls[0][0].data).toMatchObject({
        type: 'company',
        name: 'Ромашка',
        inn: '7707083893',
        source: 'prospect:jaxgo-radar',
        responsibleUserId: 'user-1'
      });
      expect(prisma.clientContact.createMany).toHaveBeenCalledWith({
        data: [{ clientId: 'client-1', contactType: 'email', value: 'info@romashka.ru', isPrimary: true }]
      });
      expect(prisma.prospect.update.mock.calls[0][0].data).toMatchObject({ clientId: 'client-1' });
    });

    it('refuses a second client for the same company', async () => {
      prisma.prospect.findFirst.mockResolvedValue({ id: 'p', status: 'won', clientId: 'client-1' });

      await expect(service.createClient('p', actor, context)).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
