import { IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

/** Fields a person may correct. Empty string clears an optional field. */
export class UpdateProspectDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  company?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  inn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  sector?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  problem?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  evidenceUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  evidenceNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contactEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  contactPhone?: string;

  // null removes the responsible person.
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  responsibleUserId?: string | null;
}
