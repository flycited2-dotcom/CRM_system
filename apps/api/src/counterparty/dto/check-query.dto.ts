import { CounterpartyVerdict } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CheckQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsEnum(CounterpartyVerdict)
  verdict?: CounterpartyVerdict;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  take?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip?: number;
}

export class InnQueryDto {
  @IsString()
  @MaxLength(20)
  inn!: string;
}

export class SearchQueryDto {
  @IsString()
  @MaxLength(200)
  query!: string;
}
