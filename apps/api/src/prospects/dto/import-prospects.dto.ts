import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

/** Manual import from the section: CSV text or a JSON list pasted by a person. */
export class ImportProspectsDto {
  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  csv?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  items?: unknown[];
}
