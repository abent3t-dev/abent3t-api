import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { IsYearQuery } from '../../common/dto/year-query.util';
import { ColumnFilterablePaginationDto } from '../../common/column-filters/column-query.dto';

/** Estatus derivados legibles (A6): `cancelled` no es un DocumentStatus de SAP. */
export const SAP_DOC_STATUS_KEYS = ['open', 'close', 'cancelled'] as const;
export type SapDocStatusKey = (typeof SAP_DOC_STATUS_KEYS)[number];

/**
 * Convierte `status=open,close` (o repetido) en arreglo (A5: multi-selección).
 * Cada valor se valida contra la lista de estatus derivados.
 */
export function toStatusList(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const raw: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [value];
  const parts = raw
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => v !== '');
  return parts.length ? Array.from(new Set(parts)) : undefined;
}

/**
 * Query de los listados GET /sap/purchase-orders|purchase-requests (y de sus
 * exports). `status` acepta uno o varios alias separados por coma
 * (`open`, `close`, `cancelled`); el service los traduce al ERP.
 * `page`/`limit`/`search` (número de documento o proveedor/solicitante) y
 * los filtros por columna (E1: `filters`/`sort`/`order`) vienen de la base.
 */
export class SapDocQueryDto extends ColumnFilterablePaginationDto {
  @IsOptional()
  @Transform(({ value }) => toStatusList(value))
  @IsIn(SAP_DOC_STATUS_KEYS, { each: true })
  status?: SapDocStatusKey[];

  /** Rango sobre doc_date (fecha del documento). */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  /** D4 (2026-09-23): año calendario de doc_date. */
  @IsYearQuery()
  year?: number;

  /**
   * D1 (2026-09-23), solo OC: `sap` = capturadas en SAP; `maximo` = ligadas
   * a una PO de Maximo (NumAtCard = PONUM o, desde el mapper 1.4.0, la PO
   * anotada en los Comentarios).
   */
  @IsOptional()
  @IsIn(['sap', 'maximo'])
  origin?: 'sap' | 'maximo';

  /** G1 (2026-09-28), solo OC: proveedor exacto (clic en el top de Reportes). */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  card_code?: string;

  /**
   * K7.4 (2026-10-05), solo OC: número de OC exacto (DocNum). Lo usa el link
   * "OC en SAP" del detalle de la PO de Maximo: la búsqueda libre también
   * compara contra DocEntry (otra secuencia que se traslapa con DocNum) y
   * contra subcadenas, y abría OC sin relación.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  doc_num?: number;

  /**
   * G1, solo OC: `true` = sin las migradas de Maximo que existen allá (D1),
   * las mismas OC que cuenta el top de proveedores de SAP.
   */
  @IsOptional()
  @IsIn(['true'])
  counted_once?: 'true';

  /**
   * G3 (2026-09-28), solo solicitudes: `true` = pendientes de gestionar,
   * que ninguna OC no cancelada usa como base (sin OC todavía).
   */
  @IsOptional()
  @IsIn(['true'])
  sin_oc?: 'true';
}
