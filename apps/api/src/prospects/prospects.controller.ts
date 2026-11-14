import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import type { AuthenticatedUser } from '../common/types/authenticated-user';
import type { RequestContext } from '../common/types/request-context';
import { AddProspectNoteDto } from './dto/add-note.dto';
import { ChangeProspectStatusDto } from './dto/change-prospect-status.dto';
import { ImportProspectsDto } from './dto/import-prospects.dto';
import { ProspectQueryDto } from './dto/prospect-query.dto';
import { SetConsentDto } from './dto/set-consent.dto';
import { UpdateProspectDto } from './dto/update-prospect.dto';
import { parseCsv } from './prospect-import';
import { ProspectsService } from './prospects.service';

const MAX_IMPORT_ROWS = 500;

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('prospects')
export class ProspectsController {
  constructor(private readonly prospectsService: ProspectsService) {}

  @Get()
  @Permissions('prospects.view')
  list(@Query() query: ProspectQueryDto) {
    return this.prospectsService.list(query);
  }

  @Get('summary')
  @Permissions('prospects.view')
  summary() {
    return this.prospectsService.summary();
  }

  @Get('sources')
  @Permissions('prospects.view')
  sources() {
    return this.prospectsService.sources();
  }

  /** CSV or a JSON list pasted by a person: the same rules as the intake API. */
  @Post('import')
  @Permissions('prospects.create')
  async import(
    @Body() dto: ImportProspectsDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    const items = dto.items ?? (dto.csv ? parseCsv(dto.csv) : []);

    if (items.length === 0) {
      throw new BadRequestException('Нет записей для импорта');
    }

    if (items.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(`За один импорт не более ${MAX_IMPORT_ROWS} строк`);
    }

    const result = await this.prospectsService.importItems(items, {
      actor: user,
      context: this.getRequestContext(request)
    });

    return { success: true, received: items.length, ...result };
  }

  @Get(':id')
  @Permissions('prospects.view')
  findById(@Param('id', ParseUUIDPipe) id: string) {
    return this.prospectsService.findById(id);
  }

  @Patch(':id')
  @Permissions('prospects.update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProspectDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.update(id, dto, user, this.getRequestContext(request));
  }

  @Post(':id/change-status')
  @Permissions('prospects.update')
  changeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeProspectStatusDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.changeStatus(id, dto, user, this.getRequestContext(request));
  }

  @Post(':id/consent')
  @Permissions('prospects.update')
  setConsent(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetConsentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.setConsent(id, dto, user, this.getRequestContext(request));
  }

  @Post(':id/notes')
  @Permissions('prospects.update')
  addNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddProspectNoteDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.addNote(id, dto.text, user, this.getRequestContext(request));
  }

  @Post(':id/proposal')
  @Permissions('prospects.update')
  generateProposal(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.generateProposal(id, user, this.getRequestContext(request));
  }

  @Post(':id/create-client')
  @Permissions('prospects.update', 'clients.create')
  createClient(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.createClient(id, user, this.getRequestContext(request));
  }

  @Delete(':id')
  @Permissions('prospects.delete')
  softDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request
  ) {
    return this.prospectsService.softDelete(id, user, this.getRequestContext(request));
  }

  @Get(':id/history')
  @Permissions('prospects.view')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.prospectsService.history(id);
  }

  private getRequestContext(request: Request): RequestContext {
    return {
      ipAddress: request.ip,
      userAgent: request.headers['user-agent']
    };
  }
}
