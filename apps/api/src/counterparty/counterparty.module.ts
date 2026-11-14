import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PrismaModule } from '../prisma/prisma.module';
import { CheckoClient } from './checko.client';
import { CounterpartyService } from './counterparty.service';

@Module({
  imports: [PrismaModule, AuditModule],
  providers: [CheckoClient, CounterpartyService],
  exports: [CounterpartyService]
})
export class CounterpartyModule {}
