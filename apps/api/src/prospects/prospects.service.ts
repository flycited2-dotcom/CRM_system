import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ClientContactType,
  ConsentStatus,
  Integration,
  Prisma,
  ProspectStatus
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/types/authenticated-user';
import type { RequestContext } from '../common/types/request-context';
import { normalizeEmail, normalizePhone } from '../integrations/normalize';
import { PrismaService } from '../prisma/prisma.service';
import type { ChangeProspectStatusDto } from './dto/change-prospect-status.dto';
import type { ProspectQueryDto } from './dto/prospect-query.dto';
import type { SetConsentDto } from './dto/set-consent.dto';
import type { UpdateProspectDto } from './dto/update-prospect.dto';
import {
  companyFingerprint,
  draftProposal,
  isValidInn,
  normalizeUrl,
  parseProspect,
  scoreProspect,
  siteDomain,
  type ParsedProspect
} from './prospect-import';

const DEFAULT_PAGE_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

const CLOSED_STATUSES: ProspectStatus[] = [ProspectStatus.won, ProspectStatus.lost];

// Statuses that mean someone will contact or is already talking to the company.
const CONTACT_STATUSES: ProspectStatus[] = [ProspectStatus.contact_approved, ProspectStatus.in_progress];

// A client is created once the company is actually being talked to.
const CLIENT_READY_STATUSES: ProspectStatus[] = [
  ProspectStatus.contact_approved,
  ProspectStatus.in_progress,
  ProspectStatus.won
];

// Source fields an import may fill in on an existing prospect, when they are still empty.
const FILLABLE_FIELDS = [
  'inn',
  'website',
  'domain',
  'city',
  'sector',
  'problem',
  'evidenceUrl',
  'evidenceNote',
  'contactEmail',
  'contactPhone'
] as const;

const prospectInclude = {
  responsibleUser: { select: { id: true, fullName: true, email: true } },
  client: { select: { id: true, name: true } },
  integration: { select: { id: true, name: true, code: true } }
} satisfies Prisma.ProspectInclude;

const matchSelect = {
  id: true,
  deletedAt: true,
  integrationId: true,
  externalId: true,
  inn: true,
  domain: true,
  fingerprint: true,
  consentStatus: true,
  ...Object.fromEntries(FILLABLE_FIELDS.map((field) => [field, true]))
} as Prisma.ProspectSelect;

type StoredMatch = {
  id: string;
  deletedAt: Date | null;
  integrationId: string | null;
  externalId: string | null;
  inn: string | null;
  domain: string | null;
  fingerprint: string;
  consentStatus: ConsentStatus;
} & Record<(typeof FILLABLE_FIELDS)[number], string | null>;

export type ImportOrigin = {
  // Set for deliveries through the intake API.
  integration?: Integration;
  // Set for a manual import from the section.
  actor?: AuthenticatedUser;
  context?: RequestContext;
};

export type ImportResult = {
  created: number;
  updated: number;
  skipped: number;
  sentToReview: number;
  errors: { index: number; error: string }[];
};

function isBlank(value: unknown) {
  return value === null || value === undefined || value === '';
}

@Injectable()
export class ProspectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService
  ) {}

  async list(query: ProspectQueryDto) {
    const conditions: Prisma.ProspectWhereInput[] = [{ deletedAt: null }];

    if (query.status) {
      conditions.push({ status: query.status });
    }

    if (query.onlyOpen) {
      conditions.push({ status: { notIn: CLOSED_STATUSES } });
    }

    if (query.source) {
      conditions.push({ source: query.source });
    }

    if (query.responsibleUserId) {
      conditions.push({ responsibleUserId: query.responsibleUserId });
    }

    if (query.minScore !== undefined) {
      conditions.push({ score: { gte: query.minScore } });
    }

    if (query.search) {
      const contains = { contains: query.search, mode: 'insensitive' as const };

      conditions.push({
        OR: [
          { company: contains },
          { inn: contains },
          { domain: contains },
          { city: contains },
          { sector: contains },
          { problem: contains }
        ]
      });
    }

    const where: Prisma.ProspectWhereInput = { AND: conditions };
    const [items, total] = await Promise.all([
      this.prisma.prospect.findMany({
        where,
        orderBy: [{ score: 'desc' }, { createdAt: 'desc' }],
        take: query.take ?? DEFAULT_PAGE_SIZE,
        skip: query.skip ?? 0,
        include: prospectInclude
      }),
      this.prisma.prospect.count({ where })
    ]);

    return { items, total };
  }

  /**
   * Funnel counters. "Found" companies are not buyers: the funnel shows how many
   * were checked, cleared for contact, talked to and sold to.
   */
  async summary() {
    const alive: Prisma.ProspectWhereInput = { deletedAt: null };
    const [byStatus, newLastDay, bySource] = await Promise.all([
      this.prisma.prospect.groupBy({ by: ['status'], where: alive, _count: { _all: true } }),
      this.prisma.prospect.count({
        where: { ...alive, createdAt: { gte: new Date(Date.now() - DAY_MS) } }
      }),
      this.prisma.prospect.groupBy({
        by: ['source'],
        where: { ...alive, status: { notIn: CLOSED_STATUSES } },
        _count: { _all: true }
      })
    ]);
    const counts = Object.fromEntries(
      Object.values(ProspectStatus).map((status) => [status, 0])
    ) as Record<ProspectStatus, number>;

    for (const row of byStatus) {
      counts[row.status] = row._count._all;
    }

    return {
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
      open: Object.values(counts).reduce((sum, value) => sum + value, 0) - counts.won - counts.lost,
      newLastDay,
      byStatus: counts,
      bySource: bySource
        .map((row) => ({ source: row.source ?? 'manual', count: row._count._all }))
        .sort((left, right) => right.count - left.count)
    };
  }

  /** Distinct sources, for the list filter. */
  async sources() {
    const rows = await this.prisma.prospect.findMany({
      where: { deletedAt: null, source: { not: null } },
      distinct: ['source'],
      select: { source: true },
      orderBy: { source: 'asc' }
    });

    return rows.map((row) => row.source).filter((source): source is string => Boolean(source));
  }

  async findById(id: string) {
    const prospect = await this.prisma.prospect.findFirst({
      where: { id, deletedAt: null },
      include: prospectInclude
    });

    if (!prospect) {
      throw new NotFoundException('Prospect not found');
    }

    return prospect;
  }

  async update(id: string, dto: UpdateProspectDto, actor: AuthenticatedUser, context: RequestContext) {
    const current = await this.findById(id);
    const data: Prisma.ProspectUncheckedUpdateInput = { updatedBy: actor.id };
    const clean = (value: string | undefined) => (value === undefined ? undefined : value.trim() || null);

    if (dto.company !== undefined) {
      if (!dto.company.trim()) {
        throw new BadRequestException('Название компании не может быть пустым');
      }

      data.company = dto.company.trim();
    }

    if (dto.inn !== undefined) {
      const inn = dto.inn.replace(/\s/g, '');

      if (inn && !isValidInn(inn)) {
        throw new BadRequestException('ИНН не прошёл проверку контрольных цифр');
      }

      data.inn = inn || null;
    }

    for (const field of ['website', 'evidenceUrl'] as const) {
      const value = dto[field];

      if (value !== undefined) {
        const url = normalizeUrl(value);

        if (value.trim() && !url) {
          throw new BadRequestException(
            field === 'website' ? 'Сайт указан некорректно' : 'Ссылка на доказательство некорректна'
          );
        }

        data[field] = url ?? null;
      }
    }

    if (dto.website !== undefined) {
      data.domain = siteDomain(data.website as string | null) ?? null;
    }

    if (dto.contactEmail !== undefined) {
      const email = normalizeEmail(dto.contactEmail);

      if (dto.contactEmail.trim() && !email) {
        throw new BadRequestException('Некорректный email');
      }

      data.contactEmail = email ?? null;
    }

    if (dto.contactPhone !== undefined) {
      data.contactPhone = normalizePhone(dto.contactPhone) ?? null;
    }

    for (const field of ['city', 'sector', 'problem', 'evidenceNote'] as const) {
      if (dto[field] !== undefined) {
        data[field] = clean(dto[field]);
      }
    }

    if (dto.country !== undefined) {
      data.country = dto.country.trim() || current.country;
    }

    if (dto.responsibleUserId !== undefined) {
      if (dto.responsibleUserId) {
        await this.ensureUser(dto.responsibleUserId);
      }

      data.responsibleUserId = dto.responsibleUserId;
    }

    const merged = { ...current, ...data } as typeof current;

    data.fingerprint = companyFingerprint(merged.company, merged.country, merged.city);

    const { score, reason } = scoreProspect(merged);

    data.score = score;
    data.scoreReason = reason;

    const prospect = await this.prisma.prospect.update({ where: { id }, data, include: prospectInclude });

    await this.auditService.log({
      userId: actor.id,
      action: 'prospect.update',
      entityType: 'prospect',
      entityId: id,
      newValue: Object.fromEntries(
        Object.entries(dto).map(([key, value]) => [key, value ?? null])
      ) as Prisma.InputJsonObject,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return prospect;
  }

  async changeStatus(
    id: string,
    dto: ChangeProspectStatusDto,
    actor: AuthenticatedUser,
    context: RequestContext
  ) {
    const current = await this.findById(id);

    if (
      CONTACT_STATUSES.includes(dto.status) &&
      (current.consentStatus !== ConsentStatus.opted_in || !current.consentBasis)
    ) {
      throw new BadRequestException(
        'Сначала зафиксируйте основание для контакта: согласие компании и откуда оно известно'
      );
    }

    const prospect = await this.prisma.prospect.update({
      where: { id },
      data: {
        status: dto.status,
        // A person looked at it: the automatic reason no longer applies.
        ...(dto.status !== ProspectStatus.review ? { reviewReason: null } : {}),
        updatedBy: actor.id
      },
      include: prospectInclude
    });

    await this.auditService.log({
      userId: actor.id,
      action: 'prospect.status',
      entityType: 'prospect',
      entityId: id,
      oldValue: { status: current.status },
      newValue: { status: dto.status, comment: dto.comment ?? null },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return prospect;
  }

  /**
   * Records whether the company may be contacted. Consent needs its basis. Losing
   * consent moves a company that was cleared for contact back to "qualified".
   */
  async setConsent(id: string, dto: SetConsentDto, actor: AuthenticatedUser, context: RequestContext) {
    const current = await this.findById(id);
    const basis = dto.basis?.trim() || null;

    if (dto.consentStatus === ConsentStatus.opted_in && (!basis || basis.length < 5)) {
      throw new BadRequestException('Укажите основание: кто и как дал согласие на контакт');
    }

    const losesContact =
      dto.consentStatus !== ConsentStatus.opted_in && CONTACT_STATUSES.includes(current.status);
    const { score, reason } = scoreProspect({ ...current, consentStatus: dto.consentStatus });
    const prospect = await this.prisma.prospect.update({
      where: { id },
      data: {
        consentStatus: dto.consentStatus,
        consentBasis: basis,
        score,
        scoreReason: reason,
        ...(losesContact ? { status: ProspectStatus.qualified } : {}),
        updatedBy: actor.id
      },
      include: prospectInclude
    });

    await this.auditService.log({
      userId: actor.id,
      action: 'prospect.consent',
      entityType: 'prospect',
      entityId: id,
      oldValue: { consentStatus: current.consentStatus, status: current.status },
      newValue: {
        consentStatus: dto.consentStatus,
        basis,
        status: prospect.status
      },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return prospect;
  }

  async addNote(id: string, note: string, actor: AuthenticatedUser, context: RequestContext) {
    await this.findById(id);

    const entry = await this.auditService.log({
      userId: actor.id,
      action: 'prospect.note',
      entityType: 'prospect',
      entityId: id,
      newValue: { text: note.trim() },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return { success: true, id: entry.id };
  }

  /** Template offer draft. Stored on the prospect and never sent by the CRM. */
  async generateProposal(id: string, actor: AuthenticatedUser, context: RequestContext) {
    const current = await this.findById(id);
    const draft = draftProposal(current);
    const prospect = await this.prisma.prospect.update({
      where: { id },
      data: { proposalDraft: draft, updatedBy: actor.id },
      include: prospectInclude
    });

    await this.auditService.log({
      userId: actor.id,
      action: 'prospect.proposal',
      entityType: 'prospect',
      entityId: id,
      newValue: { note: 'Создан черновик КП, сообщение не отправлено' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return prospect;
  }

  /** Creates a client card (company) from a prospect the team is in contact with. */
  async createClient(id: string, actor: AuthenticatedUser, context: RequestContext) {
    const current = await this.findById(id);

    if (current.clientId) {
      throw new BadRequestException('Клиент для этой компании уже создан');
    }

    if (!CLIENT_READY_STATUSES.includes(current.status)) {
      throw new BadRequestException(
        'Клиента создают после согласования контакта: переведите компанию в «Контакт согласован»'
      );
    }

    const prospect = await this.prisma.$transaction(async (tx) => {
      const client = await tx.client.create({
        data: {
          type: 'company',
          status: 'active',
          name: current.company,
          inn: current.inn,
          city: current.city,
          source: `prospect:${current.source ?? 'manual'}`,
          responsibleUserId: current.responsibleUserId ?? actor.id,
          comment: [current.website, current.problem].filter(Boolean).join('\n') || null,
          createdBy: actor.id,
          updatedBy: actor.id
        }
      });
      const contacts = [
        current.contactEmail
          ? { clientId: client.id, contactType: ClientContactType.email, value: current.contactEmail, isPrimary: true }
          : null,
        current.contactPhone
          ? { clientId: client.id, contactType: ClientContactType.phone, value: current.contactPhone, isPrimary: true }
          : null
      ].filter((contact): contact is NonNullable<typeof contact> => Boolean(contact));

      if (contacts.length > 0) {
        await tx.clientContact.createMany({ data: contacts });
      }

      return tx.prospect.update({
        where: { id },
        data: { clientId: client.id, updatedBy: actor.id },
        include: prospectInclude
      });
    });

    await this.auditService.log({
      userId: actor.id,
      action: 'prospect.create_client',
      entityType: 'prospect',
      entityId: id,
      newValue: { clientId: prospect.clientId },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return prospect;
  }

  async softDelete(id: string, actor: AuthenticatedUser, context: RequestContext) {
    await this.findById(id);
    await this.prisma.prospect.update({
      where: { id },
      data: { deletedAt: new Date(), updatedBy: actor.id }
    });

    await this.auditService.log({
      userId: actor.id,
      action: 'prospect.delete',
      entityType: 'prospect',
      entityId: id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent
    });

    return { success: true };
  }

  async history(id: string) {
    await this.findById(id);

    return this.prisma.activityLog.findMany({
      where: { entityType: 'prospect', entityId: id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { user: { select: { id: true, fullName: true, email: true } } }
    });
  }

  /**
   * Stores found companies from an agent or a manual import, one by one.
   *
   * An existing prospect is recognised by the source's own id, then INN, then
   * site domain, then normalised name + country + city. It only gets its empty
   * fields filled in; status, consent granted by a person and other decisions
   * stay. A prospect deleted in the CRM stays deleted. Repeating a delivery is safe.
   */
  async importItems(items: unknown[], origin: ImportOrigin): Promise<ImportResult> {
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, sentToReview: 0, errors: [] };
    const source = origin.integration?.code ?? 'manual';

    for (const [index, raw] of items.entries()) {
      const outcome = parseProspect(raw);

      if (!outcome.ok) {
        result.errors.push({ index, error: outcome.error });
        continue;
      }

      const parsed = outcome.prospect;
      // A source id only identifies a record within its own integration.
      const externalId = origin.integration ? parsed.externalId : undefined;

      try {
        const existing = await this.findMatch(parsed, origin.integration?.id, externalId);

        if (existing) {
          const changed = await this.mergeInto(existing, parsed);

          result[changed ? 'updated' : 'skipped'] += 1;
          continue;
        }

        await this.createFromImport(parsed, source, externalId, origin);
        result.created += 1;

        if (parsed.status === 'review') {
          result.sentToReview += 1;
        }
      } catch (error) {
        // Two deliveries of the same record racing: the unique (integration, externalId) pair lets one through.
        if ((error as { code?: string }).code === 'P2002') {
          result.skipped += 1;
          continue;
        }

        result.errors.push({ index, error: 'Не удалось сохранить запись' });
      }
    }

    return result;
  }

  private async findMatch(parsed: ParsedProspect, integrationId?: string, externalId?: string) {
    const conditions: Prisma.ProspectWhereInput[] = [{ fingerprint: parsed.fingerprint }];

    if (integrationId && externalId) {
      conditions.push({ integrationId, externalId });
    }

    if (parsed.inn) {
      conditions.push({ inn: parsed.inn });
    }

    if (parsed.domain) {
      conditions.push({ domain: parsed.domain });
    }

    const candidates = (await this.prisma.prospect.findMany({
      where: { OR: conditions },
      select: matchSelect,
      orderBy: { createdAt: 'asc' },
      take: 20
    })) as unknown as StoredMatch[];

    const byPriority: ((candidate: StoredMatch) => boolean)[] = [
      (candidate) => Boolean(externalId) && candidate.integrationId === integrationId && candidate.externalId === externalId,
      (candidate) => Boolean(parsed.inn) && candidate.inn === parsed.inn,
      (candidate) => Boolean(parsed.domain) && candidate.domain === parsed.domain,
      (candidate) => candidate.fingerprint === parsed.fingerprint
    ];

    for (const matches of byPriority) {
      const found = candidates.find(matches);

      if (found) {
        return found;
      }
    }

    return null;
  }

  /** Fills empty source fields of an existing prospect. Returns whether anything changed. */
  private async mergeInto(existing: StoredMatch, parsed: ParsedProspect) {
    if (existing.deletedAt) {
      return false;
    }

    const data: Prisma.ProspectUncheckedUpdateInput = {};

    for (const field of FILLABLE_FIELDS) {
      const incoming = parsed[field];

      if (!isBlank(incoming) && isBlank(existing[field])) {
        data[field] = incoming;
      }
    }

    // A refusal reported by the source is kept; consent is only granted by a person.
    if (parsed.consentStatus === ConsentStatus.not_allowed && existing.consentStatus === ConsentStatus.unknown) {
      data.consentStatus = ConsentStatus.not_allowed;
    }

    const changed = Object.keys(data).length > 0;

    if (changed) {
      const merged = { ...existing, ...data } as StoredMatch & { consentStatus: ConsentStatus };
      const { score, reason } = scoreProspect(merged);

      data.score = score;
      data.scoreReason = reason;
    }

    await this.prisma.prospect.update({
      where: { id: existing.id },
      data: { ...data, lastSeenAt: new Date() }
    });

    if (changed) {
      await this.auditService.log({
        action: 'prospect.import_update',
        entityType: 'prospect',
        entityId: existing.id,
        newValue: { filled: Object.keys(data).filter((key) => !['score', 'scoreReason'].includes(key)) }
      });
    }

    return changed;
  }

  private async createFromImport(
    parsed: ParsedProspect,
    source: string,
    externalId: string | undefined,
    origin: ImportOrigin
  ) {
    const prospect = await this.prisma.prospect.create({
      data: {
        company: parsed.company,
        inn: parsed.inn,
        website: parsed.website,
        domain: parsed.domain,
        country: parsed.country,
        city: parsed.city,
        sector: parsed.sector,
        problem: parsed.problem,
        evidenceUrl: parsed.evidenceUrl,
        evidenceNote: parsed.evidenceNote,
        contactEmail: parsed.contactEmail,
        contactPhone: parsed.contactPhone,
        consentStatus: parsed.consentStatus,
        score: parsed.score,
        scoreReason: parsed.scoreReason,
        status: parsed.status,
        reviewReason: parsed.reviewReason,
        fingerprint: parsed.fingerprint,
        payloadJson: Object.keys(parsed.payloadJson).length > 0 ? parsed.payloadJson : undefined,
        source,
        integrationId: origin.integration?.id,
        externalId,
        createdBy: origin.actor?.id,
        updatedBy: origin.actor?.id
      },
      select: { id: true }
    });

    await this.auditService.log({
      userId: origin.actor?.id,
      action: 'prospect.create',
      entityType: 'prospect',
      entityId: prospect.id,
      newValue: { source, status: parsed.status, reviewReason: parsed.reviewReason ?? null },
      ipAddress: origin.context?.ipAddress,
      userAgent: origin.context?.userAgent
    });

    return prospect;
  }

  private async ensureUser(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true }
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }
  }
}
