import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export const CHECK_ENTITY_TYPES = ['tender', 'client', 'prospect'] as const;

export class RunCheckDto {
  @IsString()
  @MaxLength(20)
  inn!: string;

  // Run a new check even when a fresh one is stored.
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  // The card the check was started from, for the history.
  @IsOptional()
  @IsIn(CHECK_ENTITY_TYPES)
  entityType?: (typeof CHECK_ENTITY_TYPES)[number];

  @IsOptional()
  @IsUUID()
  entityId?: string;
}
