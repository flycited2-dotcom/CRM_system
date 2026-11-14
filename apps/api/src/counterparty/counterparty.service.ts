import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CounterpartyVerdict, Prisma, type CounterpartyCheck } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { isValidInn } from '../common/inn';
import { PrismaService } from '../prisma/prisma.service';
import { CheckoClient } from './checko.client';
import { buildSummary, verdictOf, type CheckoRaw } from './counterparty-summary';

export type CheckTrigger = 'manual' | 'tender' | 'prospect' | 'client';

export type CheckOptions = {
  trigger: CheckTrigger;
  entityType?: string;
  entityId?: string;
  actorId?: string;
  // Run a new check even when a fresh one is stored.
  force?: boolean;
};

export type CounterpartyCandidate = {
  inn: string;
  ogrn?: string;
  name: string;
  region?: string;
  address?: string;
  status?: string;
};

export type CheckListQuery = { search?: string; verdict?: CounterpartyVerdict; take?: number; skip?: number };

const DAY_MS = 24 * 60 * 60 * 1000;
// A stored check is shown instead of a new one while it is younger than this.
export const FRESH_DAYS = 30;
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;
const MAX_PAGE_SIZE = 200;

const MISSING_DATA_LABELS: Record<string, string> = {
  'legal-cases': 'арбитражные дела',
  enforcements: 'исполнительные производства'
};

// Fields of a check that lists and cards need; the raw Checko answers stay in the database.
export const checkSelect = {
  id: true,
  inn: true,
  ogrn: true,
  name: true,
  kind: true,
  verdict: true,
  reasonsJson: true,
  summaryJson: true,
  requestsUsed: true,
  trigger: true,
  entityType: true,
  entityId: true,
  error: true,
  checkedAt: true,
  checkedBy: { select: { id: true, fullName: true } }
} satisfies Prisma.CounterpartyCheckSelect;

/** Start of the current day in Moscow, as a UTC instant. */
export function moscowDayStart(now: Date = new Date()) {
  const moscow = new Date(now.getTime() + MOSCOW_OFFSET_MS);
  return new Date(Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth(), moscow.getUTCDate()) - MOSCOW_OFFSET_MS);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

@Injectable()
export class CounterpartyService {
  // One check per INN at a time: a second caller waits for the first one's result.
  private readonly inFlight = new Map<string, Promise<CounterpartyCheck>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly checko: CheckoClient
  ) {}

  isConfigured() {
    return this.checko.isConfigured();
  }

  check(rawInn: string, options: CheckOptions): Promise<CounterpartyCheck> {
    const inn = (rawInn ?? '').replace(/\s/g, '');

    // Not async on purpose: the in-flight entry must be set before anything awaits.
    if (!isValidInn(inn)) {
      return Promise.reject(new BadRequestException('ИНН указан неверно: проверьте цифры'));
    }

    if (!this.checko.isConfigured()) {
      return Promise.reject(new ServiceUnavailableException('Проверка контрагентов не настроена'));
    }

    const running = this.inFlight.get(inn);

    if (running) {
      return running;
    }

    const promise = this.run(inn, options).finally(() => this.inFlight.delete(inn));
    this.inFlight.set(inn, promise);

    return promise;
  }

  private async run(inn: string, options: CheckOptions): Promise<CounterpartyCheck> {
    if (!options.force) {
      const fresh = await this.prisma.counterpartyCheck.findFirst({
        where: {
          inn,
          verdict: { not: CounterpartyVerdict.error },
          checkedAt: { gte: new Date(Date.now() - FRESH_DAYS * DAY_MS) }
        },
        orderBy: { checkedAt: 'desc' }
      });

      if (fresh) {
        return fresh;
      }
    }

    const kind = inn.length === 12 ? 'entrepreneur' : 'company';
    const base = { inn };
    const steps: [keyof CheckoRaw, string, Record<string, string>][] =
      kind === 'company'
        ? [
            ['company', 'company', base],
            ['reliability', 'reliability', base],
            ['legalCases', 'legal-cases', { ...base, role: 'defendant', actual: 'true', sort: '-date', limit: '100' }],
            ['enforcements', 'enforcements', { ...base, sort: '-date', limit: '100' }],
            ['finances', 'finances', base]
          ]
        : [
            ['entrepreneur', 'entrepreneur', base],
            ['reliability', 'reliability', base],
            ['legalCases', 'legal-cases', { ...base, role: 'defendant', actual: 'true', sort: '-date', limit: '100' }]
          ];

    const raw: CheckoRaw = {};
    const errors: Record<string, string> = {};
    let requestsUsed = 0;

    for (const [index, [field, method, params]] of steps.entries()) {
      const answer = await this.checko.get(method, params);
      requestsUsed += answer.requests;

      if (answer.ok) {
        raw[field] = answer.data;
        continue;
      }

      // For courts, bailiffs and the rest "not found" means there are no records.
      if (index > 0 && answer.notFound) {
        continue;
      }

      errors[method] = answer.message ?? 'нет данных';

      // Without the main record there is nothing to check.
      if (index === 0) {
        return this.save(inn, kind, options, {
          verdict: answer.notFound ? CounterpartyVerdict.not_found : CounterpartyVerdict.error,
          reasons: [answer.notFound ? 'Компания с таким ИНН не найдена' : 'Проверка не выполнена'],
          error: answer.message,
          requestsUsed,
          raw: { errors }
        });
      }
    }

    const summary = buildSummary(inn, raw);
    const result = verdictOf(summary);
    // Missing courts or bailiffs data must not read as "nothing found". Finances are
    // often absent for small or new companies and do not affect the verdict.
    const missing = Object.keys(errors)
      .filter((method) => method in MISSING_DATA_LABELS)
      .map((method) => MISSING_DATA_LABELS[method]);

    if (missing.length > 0) {
      result.reasons.push(`Не получены данные: ${missing.join(', ')}`);

      if (result.verdict === 'ok') {
        result.verdict = 'attention';
      }
    }

    return this.save(inn, kind, options, {
      verdict: CounterpartyVerdict[result.verdict],
      reasons: result.reasons,
      name: summary.name,
      ogrn: summary.ogrn,
      summary,
      requestsUsed,
      raw: { ...raw, errors }
    });
  }

  private async save(
    inn: string,
    kind: string,
    options: CheckOptions,
    result: {
      verdict: CounterpartyVerdict;
      reasons: string[];
      name?: string;
      ogrn?: string;
      summary?: unknown;
      error?: string;
      requestsUsed: number;
      raw: unknown;
    }
  ) {
    const check = await this.prisma.counterpartyCheck.create({
      data: {
        inn,
        ogrn: result.ogrn,
        name: result.name,
        kind,
        verdict: result.verdict,
        reasonsJson: result.reasons,
        summaryJson: (result.summary as Prisma.InputJsonValue | undefined) ?? Prisma.JsonNull,
        rawJson: result.raw as Prisma.InputJsonValue,
        requestsUsed: result.requestsUsed,
        trigger: options.trigger,
        entityType: options.entityType,
        entityId: options.entityId,
        error: result.error,
        checkedById: options.actorId
      }
    });

    await this.auditService.log({
      userId: options.actorId,
      action: 'counterparty.check',
      entityType: 'counterparty',
      entityId: check.id,
      newValue: {
        inn,
        verdict: result.verdict,
        trigger: options.trigger,
        requestsUsed: result.requestsUsed,
        ...(options.entityType ? { entityType: options.entityType, entityId: options.entityId } : {})
      }
    });

    return check;
  }

  latest(inn: string) {
    return this.prisma.counterpartyCheck.findFirst({
      where: { inn },
      orderBy: { checkedAt: 'desc' },
      select: checkSelect
    });
  }

  findById(id: string) {
    return this.prisma.counterpartyCheck.findFirst({ where: { id }, select: checkSelect });
  }

  async list(query: CheckListQuery) {
    const search = query.search?.trim();
    const where: Prisma.CounterpartyCheckWhereInput = {
      ...(query.verdict ? { verdict: query.verdict } : {}),
      ...(search
        ? {
            OR: [
              { inn: { contains: search.replace(/\s/g, '') } },
              { name: { contains: search, mode: 'insensitive' } }
            ]
          }
        : {})
    };
    const take = Math.min(Math.max(query.take ?? 50, 1), MAX_PAGE_SIZE);
    const [items, total] = await Promise.all([
      this.prisma.counterpartyCheck.findMany({
        where,
        orderBy: { checkedAt: 'desc' },
        take,
        skip: query.skip ?? 0,
        select: checkSelect
      }),
      this.prisma.counterpartyCheck.count({ where })
    ]);

    return { items, total };
  }

  /** CRM client with this INN, to link a check to the card. */
  findClient(inn: string) {
    return this.prisma.client.findFirst({ where: { inn, deletedAt: null }, select: { id: true, name: true } });
  }

  /** Companies by name: one request. */
  async searchByName(rawQuery: string): Promise<CounterpartyCandidate[]> {
    const query = (rawQuery ?? '').trim();

    if (query.replace(/[«»"'\s]/g, '').length < 4) {
      throw new BadRequestException('Для поиска по названию нужно хотя бы 4 буквы');
    }

    if (!this.checko.isConfigured()) {
      throw new ServiceUnavailableException('Проверка контрагентов не настроена');
    }

    const answer = await this.checko.get('search', {
      by: 'name',
      obj: 'org',
      query: query.slice(0, 200),
      active: 'true',
      limit: '10'
    });

    if (!answer.ok) {
      if (answer.notFound) {
        return [];
      }

      throw new ServiceUnavailableException(answer.message ?? 'Поиск не выполнен');
    }

    const records = (answer.data as { Записи?: unknown[] } | undefined)?.['Записи'] ?? [];

    return records
      .map((item) => item as Record<string, unknown>)
      .map((item) => ({
        inn: text(item['ИНН']) ?? '',
        ogrn: text(item['ОГРН']),
        name: text(item['НаимСокр']) ?? text(item['НаимПолн']) ?? '',
        region: text(item['РегионКод']),
        address: text(item['ЮрАдрес']),
        status: text(item['Статус'])
      }))
      .filter((item) => item.inn && item.name);
  }

  /**
   * Requests spent since midnight Moscow time. "auto" counts what the background
   * job spent: automatic checks and its searches of tender customers by name.
   */
  async requestsToday(scope: 'auto' | 'all', now: Date = new Date()) {
    const start = moscowDayStart(now);
    const [checks, searches] = await Promise.all([
      this.prisma.counterpartyCheck.aggregate({
        where: { checkedAt: { gte: start }, ...(scope === 'auto' ? { trigger: { not: 'manual' } } : {}) },
        _sum: { requestsUsed: true }
      }),
      this.prisma.tender.count({ where: { customerInnSearchedAt: { gte: start } } })
    ]);

    return (checks._sum.requestsUsed ?? 0) + searches;
  }

  /** What Checko itself last reported for the key: requests today and balance. */
  checkoReport() {
    return { todayRequestCount: this.checko.lastTodayRequestCount, balance: this.checko.lastBalance };
  }
}
