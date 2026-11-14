import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import type { AuthenticatedUser } from '../common/types/authenticated-user';
import { CounterpartyScheduler } from './counterparty.scheduler';
import { CounterpartyService } from './counterparty.service';
import { CheckQueryDto, InnQueryDto, SearchQueryDto } from './dto/check-query.dto';
import { RunCheckDto } from './dto/run-check.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('counterparty')
export class CounterpartyController {
  constructor(
    private readonly counterpartyService: CounterpartyService,
    private readonly scheduler: CounterpartyScheduler
  ) {}

  /** Whether checks are set up and how much of today's budget is spent. */
  @Get('status')
  @Permissions('counterparty.view')
  async status() {
    const [requestsToday, autoRequestsToday] = await Promise.all([
      this.counterpartyService.requestsToday('all'),
      this.counterpartyService.requestsToday('auto')
    ]);

    return {
      configured: this.counterpartyService.isConfigured(),
      requestsToday,
      autoRequestsToday,
      autoDailyLimit: this.scheduler.dailyLimit(),
      checko: this.counterpartyService.checkoReport()
    };
  }

  @Get('checks')
  @Permissions('counterparty.view')
  list(@Query() query: CheckQueryDto) {
    return this.counterpartyService.list(query);
  }

  /** The latest check of an INN (or null) and the CRM client with this INN. */
  @Get('checks/latest')
  @Permissions('counterparty.view')
  async latest(@Query() query: InnQueryDto) {
    const inn = query.inn.replace(/\s/g, '');
    const [check, client] = await Promise.all([
      this.counterpartyService.latest(inn),
      this.counterpartyService.findClient(inn)
    ]);

    return { check, client };
  }

  @Get('checks/:id')
  @Permissions('counterparty.view')
  async findById(@Param('id', ParseUUIDPipe) id: string) {
    const check = await this.counterpartyService.findById(id);

    if (!check) {
      throw new NotFoundException('Check not found');
    }

    return check;
  }

  /** Runs a check, or returns a fresh stored one unless force is set. */
  @Post('check')
  @Permissions('counterparty.check')
  async check(@Body() dto: RunCheckDto, @CurrentUser() user: AuthenticatedUser) {
    const stored = await this.counterpartyService.check(dto.inn, {
      trigger: 'manual',
      force: dto.force,
      entityType: dto.entityType,
      entityId: dto.entityId,
      actorId: user.id
    });
    const [check, client] = await Promise.all([
      this.counterpartyService.findById(stored.id),
      this.counterpartyService.findClient(stored.inn)
    ]);

    return { check, client };
  }

  /** Companies by name, to pick the right one before a check: one request. */
  @Get('search')
  @Permissions('counterparty.check')
  search(@Query() query: SearchQueryDto) {
    return this.counterpartyService.searchByName(query.query);
  }
}
