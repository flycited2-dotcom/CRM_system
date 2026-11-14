import { IsString, MaxLength } from 'class-validator';

export class SetCustomerInnDto {
  @IsString()
  @MaxLength(20)
  inn!: string;
}
