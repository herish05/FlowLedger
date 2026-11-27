import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { createSupplierSchema, listSuppliersQuery, updateSupplierSchema, uuid } from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { SuppliersService } from './suppliers.service';

@Controller('orgs/:orgId/suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  @RequirePermission('suppliers.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.suppliers.list(ctx, parse(listSuppliersQuery, query));
  }

  @Post()
  @RequirePermission('suppliers.write')
  create(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.suppliers.create(ctx, parse(createSupplierSchema, body));
  }

  @Get(':id')
  @RequirePermission('suppliers.read')
  detail(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.suppliers.detail(ctx, parse(uuid, id));
  }

  @Patch(':id')
  @RequirePermission('suppliers.write')
  update(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.suppliers.update(ctx, parse(uuid, id), parse(updateSupplierSchema, body));
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission('suppliers.write')
  archive(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.suppliers.archive(ctx, parse(uuid, id));
  }

  @Get(':id/statement')
  @RequirePermission('payables.read')
  statement(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.suppliers.statement(ctx, parse(uuid, id));
  }
}
