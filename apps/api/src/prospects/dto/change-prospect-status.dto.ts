import { ProspectStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

export class ChangeProspectStatusDto {
  @IsEnum(ProspectStatus)
  status: ProspectStatus;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  comment?: string;
}
