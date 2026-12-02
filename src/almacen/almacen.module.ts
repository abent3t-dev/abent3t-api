import { Module } from '@nestjs/common';
import { AlmacenConsultaService } from './almacen-consulta.service';
import { AlmacenController } from './almacen.controller';
import { AlmacenService } from './almacen.service';

/**
 * Almacén (0026, 0027 y 0029): el reporte de inventario al corte, de
 * consulta, y el inventario a cualquier fecha y hora
 * (documentation/ALMACEN.md). PrismaModule es global.
 */
@Module({
  controllers: [AlmacenController],
  providers: [AlmacenService, AlmacenConsultaService],
})
export class AlmacenModule {}
