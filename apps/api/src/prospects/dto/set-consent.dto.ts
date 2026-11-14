import { ConsentStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

export class SetConsentDto {
  @IsEnum(ConsentStatus)
  consentStatus: ConsentStatus;

  // Who agreed, when and how; required for opted_in.
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  basis?: string;
}
