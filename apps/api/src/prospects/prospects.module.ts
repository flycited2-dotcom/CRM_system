import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProspectsController } from './prospects.controller';
import { ProspectsService } from './prospects.service';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [ProspectsController],
  providers: [ProspectsService],
  exports: [ProspectsService]
})
export class ProspectsModule {}
