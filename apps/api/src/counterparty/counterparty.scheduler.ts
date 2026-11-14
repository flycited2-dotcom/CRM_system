import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, ProspectStatus, TenderStatus } from '@prisma/client';
import { isValidInn } from '../common/inn';
import { PrismaService } from '../prisma/prisma.service';
import { CounterpartyService, FRESH_DAYS, type CheckTrigger } from './counterparty.service';

const DEFAULT_AUTO_DAILY_REQUESTS = 60;
// A full company check; nothing starts unless the budget still covers one.
const CHECK_COST = 5;
const CHECKS_PER_RUN = 5;
const SEARCHES_PER_RUN = 3;
const CANDIDATES_KEPT = 5;
const FIRST_RUN_DELAY_MS = 2 * 60 * 1000;
const RUN_INTERVAL_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_ERROR_MS = 6 * 60 * 60 * 1000;
// Clients are checked automatically from this release on; older ones by the button.
const CLIENTS_CHECKED_SINCE = new Date('2026-11-15T00:00:00+03:00');

// Tenders that are not (or no longer) being worked on.
const IDLE_TENDER_STATUSES: TenderStatus[] = [
  TenderStatus.found,
  TenderStatus.lost,
  TenderStatus.declined,
  TenderStatus.not_held,
  TenderStatus.missed
];

const CHECKED_PROSPECT_STATUSES: ProspectStatus[] = [
  ProspectStatus.qualified,
  ProspectStatus.contact_approved,
  ProspectStatus.in_progress
];

type Candidate = { inn: string; trigger: CheckTrigger; entityType: string; entityId: string };

/**
 * Checks, in the background and within a daily request budget, the companies the
 * team works with: customers of tenders taken into work, qualified prospects and
 * new clients. Also looks up candidate INNs for tender customers known by name only.
 */
@Injectable()
export class CounterpartyScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CounterpartyScheduler.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly counterpartyService: CounterpartyService,
    private readonly configService: ConfigService
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') {
      return;
    }

    this.timer = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), RUN_INTERVAL_MS);
      this.timer.unref();
    }, FIRST_RUN_DELAY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
    clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) {
      return;
    }

    this.running = true;

    try {
      const result = await this.runOnce();

      if (result.checked > 0 || result.searched > 0) {
        this.logger.log(`Counterparty checks: ${result.checked} checked, ${result.searched} customers looked up`);
      }
    } catch (error) {
      this.logger.error(`Counterparty background run failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private dailyLimit() {
    const value = Number(this.configService.get<string>('CHECKO_AUTO_DAILY_REQUESTS'));
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_AUTO_DAILY_REQUESTS;
  }

  async runOnce(now: Date = new Date()): Promise<{ checked: number; searched: number }> {
    const result = { checked: 0, searched: 0 };

    if (!this.counterpartyService.isConfigured()) {
      return result;
    }

    let budget = this.dailyLimit() - (await this.counterpartyService.requestsToday('auto', now));

    if (budget < CHECK_COST) {
      return result;
    }

    for (const candidate of await this.candidates(now)) {
      if (result.checked >= CHECKS_PER_RUN || budget < CHECK_COST) {
        break;
      }

      try {
        const check = await this.counterpartyService.check(candidate.inn, {
          trigger: candidate.trigger,
          entityType: candidate.entityType,
          entityId: candidate.entityId
        });
        budget -= check.requestsUsed;
        result.checked += 1;
      } catch (error) {
        this.logger.warn(`Check of ${candidate.inn} failed: ${(error as Error).message}`);
      }
    }

    const unknownCustomers = await this.prisma.tender.findMany({
      where: {
        deletedAt: null,
        status: { notIn: IDLE_TENDER_STATUSES },
        customerInn: null,
        customerName: { not: null },
        customerInnSearchedAt: null
      },
      orderBy: { updatedAt: 'desc' },
      take: SEARCHES_PER_RUN,
      select: { id: true, customerName: true }
    });

    for (const tender of unknownCustomers) {
      if (budget < 1) {
        break;
      }

      let candidates: unknown[] = [];

      try {
        candidates = (await this.counterpartyService.searchByName(tender.customerName ?? '')).slice(0, CANDIDATES_KEPT);
        budget -= 1;
      } catch (error) {
        this.logger.warn(`Customer lookup for tender ${tender.id} failed: ${(error as Error).message}`);
      }

      await this.prisma.tender.update({
        where: { id: tender.id },
        data: {
          customerInnCandidates: candidates as Prisma.InputJsonValue,
          customerInnSearchedAt: now
        }
      });
      result.searched += 1;
    }

    return result;
  }

  /** Who is due a check, most relevant first, one entry per INN. */
  private async candidates(now: Date): Promise<Candidate[]> {
    const [tenders, prospects, clients] = await Promise.all([
      this.prisma.tender.findMany({
        where: { deletedAt: null, status: { notIn: IDLE_TENDER_STATUSES }, customerInn: { not: null } },
        orderBy: [{ takenAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
        take: 50,
        select: { id: true, customerInn: true }
      }),
      this.prisma.prospect.findMany({
        where: { deletedAt: null, status: { in: CHECKED_PROSPECT_STATUSES }, inn: { not: null } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
        select: { id: true, inn: true }
      }),
      this.prisma.client.findMany({
        where: { deletedAt: null, inn: { not: null }, createdAt: { gte: CLIENTS_CHECKED_SINCE } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, inn: true }
      })
    ]);

    const all: Candidate[] = [
      ...tenders.map((row) => ({ inn: row.customerInn ?? '', trigger: 'tender' as const, entityType: 'tender', entityId: row.id })),
      ...prospects.map((row) => ({ inn: row.inn ?? '', trigger: 'prospect' as const, entityType: 'prospect', entityId: row.id })),
      ...clients.map((row) => ({ inn: row.inn ?? '', trigger: 'client' as const, entityType: 'client', entityId: row.id }))
    ].filter((candidate) => isValidInn(candidate.inn));

    if (all.length === 0) {
      return [];
    }

    const recent = await this.prisma.counterpartyCheck.findMany({
      where: { inn: { in: [...new Set(all.map((candidate) => candidate.inn))] }, checkedAt: { gte: new Date(now.getTime() - FRESH_DAYS * DAY_MS) } },
      select: { inn: true, verdict: true, checkedAt: true }
    });
    const skip = new Set(
      recent
        .filter((check) => check.verdict !== 'error' || now.getTime() - check.checkedAt.getTime() < RETRY_AFTER_ERROR_MS)
        .map((check) => check.inn)
    );
    const seen = new Set<string>();

    return all.filter((candidate) => {
      if (skip.has(candidate.inn) || seen.has(candidate.inn)) {
        return false;
      }

      seen.add(candidate.inn);
      return true;
    });
  }
}
