import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PrismaModule } from '../prisma/prisma.module';
import { CheckoClient } from './checko.client';
import { CounterpartyScheduler } from './counterparty.scheduler';
import { CounterpartyService } from './counterparty.service';

@Module({
  imports: [PrismaModule, AuditModule],
  providers: [CheckoClient, CounterpartyService, CounterpartyScheduler],
  exports: [CounterpartyService]
})
export class CounterpartyModule {}
