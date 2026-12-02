import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Roles } from '../common/decorators/roles.decorator';
import { sendExcel } from '../common/utils/excel-export.util';
import { ALMACEN_ROLES } from './almacen-roles';
import { AlmacenConsultaService } from './almacen-consulta.service';
import { AlmacenService } from './almacen.service';

/** El filtro ?ubicacion=: la clave de una ubicación del corte o el nombre de un grupo (lo valida el service contra el corte). */
const ubicacionValida = (u?: string) => {
  if (u === undefined) return undefined;
  if (typeof u !== 'string' || u.length > 60)
    throw new BadRequestException('Ubicación inválida');
  return u;
};

/** El corte de una consulta ('AAAA-MM-DDTHH:MM'): el service lo valida contra el rango de la base. */
const corteValido = (c: string) => {
  if (typeof c !== 'string' || c.length > 19)
    throw new BadRequestException('Corte inválido');
  return c;
};

/**
 * Almacén (0026, 0027 y 0029): el reporte de inventario al corte, y las
 * consultas a cualquier fecha y hora (/almacen/consultas/:corte, calculadas
 * con la base publicada). Todos los handlers llevan @Roles, también los GET
 * (como FP&A): lo pinza almacen-access-model.spec.ts. Solo lectura; los cortes
 * y la base se cargan con `npm run almacen:cargar` y
 * `npm run almacen:cargar-base`.
 */
@Controller('almacen')
export class AlmacenController {
  constructor(
    private readonly service: AlmacenService,
    private readonly consultas: AlmacenConsultaService,
  ) {}

  @Roles(...ALMACEN_ROLES)
  @Get('cortes')
  cortes() {
    return this.service.cortes();
  }

  @Roles(...ALMACEN_ROLES)
  @Get('cortes/:id')
  detalle(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('ubicacion') ubicacion?: string,
  ) {
    return this.service.detalle(id, ubicacionValida(ubicacion));
  }

  @Roles(...ALMACEN_ROLES)
  @Get('cortes/:id/existencias')
  existencias(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('ubicacion') ubicacion?: string,
  ) {
    return this.service.existencias(id, ubicacionValida(ubicacion));
  }

  @Roles(...ALMACEN_ROLES)
  @Get('cortes/:id/devoluciones')
  devoluciones(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.devoluciones(id);
  }

  @Roles(...ALMACEN_ROLES)
  @Get('cortes/:id/excel')
  async excel(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { nombre, archivo } = await this.service.excel(id);
    sendExcel(res, archivo, nombre);
  }

  /** Lo que se puede consultar: el rango de fechas y la lectura de Maximo de la que sale. */
  @Roles(...ALMACEN_ROLES)
  @Get('consultas')
  rango() {
    return this.consultas.rango();
  }

  @Roles(...ALMACEN_ROLES)
  @Get('consultas/:corte')
  consulta(
    @Param('corte') corte: string,
    @Query('ubicacion') ubicacion?: string,
  ) {
    return this.consultas.detalle(
      corteValido(corte),
      ubicacionValida(ubicacion),
    );
  }

  @Roles(...ALMACEN_ROLES)
  @Get('consultas/:corte/existencias')
  consultaExistencias(
    @Param('corte') corte: string,
    @Query('ubicacion') ubicacion?: string,
  ) {
    return this.consultas.existencias(
      corteValido(corte),
      ubicacionValida(ubicacion),
    );
  }

  @Roles(...ALMACEN_ROLES)
  @Get('consultas/:corte/devoluciones')
  consultaDevoluciones(@Param('corte') corte: string) {
    return this.consultas.devoluciones(corteValido(corte));
  }

  @Roles(...ALMACEN_ROLES)
  @Get('consultas/:corte/excel')
  async consultaExcel(@Param('corte') corte: string, @Res() res: Response) {
    const { nombre, archivo } = await this.consultas.excel(corteValido(corte));
    sendExcel(res, archivo, nombre);
  }
}
