/**
 * Almacén — el motor de las consultas: guarda la base leída y calcula cortes
 * (con un caché de los últimos), para la página y para el Excel. Corre en un
 * hilo aparte (consulta.worker.ts): un corte tarda unas décimas de segundo y
 * su Excel unos segundos, y así no detiene al resto del api. En las pruebas
 * corre en el mismo proceso.
 */
import { GRUPOS, type Modelo } from './calculo';
import { leerBase, type Base } from './base';
import type { Ubicacion } from './catalogos';
import { excelConsulta, nombreExcel } from './excel';
import { fechaLarga, notasConsulta } from './notas';
import {
  calcularCorte,
  dia,
  paraPlataforma,
  type DevolucionPlataforma,
  type ExistenciaPlataforma,
  type Filas,
} from './reporte';

export interface TotalesConsulta {
  pesos: number;
  pesosOc: number;
  articulos: number;
  unidades: number;
  sinValuarArticulos: number;
  sinValuarUnidades: number;
}

export interface NegativoConsulta {
  almacen: string;
  parte: string;
  descripcion: string;
  saldo: number;
  unidad: string;
}

/** Lo que regresa una consulta: lo mismo que un corte cargado, más lo propio de la consulta. */
export interface ResultadoConsulta {
  corte: string;
  /** Cuándo se calculó (hora de México, sin zona). */
  calculadoEn: string;
  titulo: string;
  fuente: string;
  totales: TotalesConsulta;
  ubicaciones: Ubicacion[];
  /** Todas las ubicaciones de Maximo, tengan o no saldo a esa fecha (para el filtro de la página). */
  ubicacionesMaximo: string[];
  notas: [string, string][];
  existencias: ExistenciaPlataforma[];
  devoluciones: DevolucionPlataforma[];
  devolucionesPorMes: { mes: string; lineas: number; unidades: number }[];
  /** Desde cuándo van las devoluciones sin OT (el día 1 del mes anterior al corte). */
  desdeDevoluciones: string;
  negativos: NegativoConsulta[];
}

/** Lo que el hilo recibe. */
export type Pedido =
  | { id: number; tipo: 'cargar'; baseId: string; datos: Uint8Array }
  | { id: number; tipo: 'consulta'; baseId: string; corte: string }
  | { id: number; tipo: 'excel'; baseId: string; corte: string };

/** Lo que el hilo contesta. */
export type Respuesta =
  | {
      id: number;
      ok: true;
      resultado?: ResultadoConsulta;
      excel?: ExcelConsulta;
    }
  | { id: number; ok: false; error: string };

export interface ExcelConsulta {
  nombre: string;
  archivo: Uint8Array;
}

/** La hora de México, sin zona (desde 2022 no hay horario de verano: UTC-6). */
export const ahoraMexico = () =>
  new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 19);
const r4 = (x: number) => Math.round(x * 10000) / 10000;
/** Los cortes que guarda el hilo (cada uno, unas decenas de MB; el Excel de uno en caché sale sin recalcular). */
const CORTES_EN_CACHE = 3;

export class Motor {
  private base: { id: string; base: Base } | null = null;
  private cache = new Map<
    string,
    { m: Modelo; filas: Filas; resultado: ResultadoConsulta }
  >();

  baseCargada(): string | null {
    return this.base?.id ?? null;
  }

  /** Lee la base (el .json.gz de almacen_bases.datos); si trae problemas, no la usa. */
  cargar(id: string, datos: Uint8Array) {
    const { base, problemas } = leerBase(datos);
    if (problemas.length)
      throw new Error(
        `La base del almacén no se puede usar: ${problemas.slice(0, 5).join('; ')}`,
      );
    this.base = { id, base };
    this.cache.clear();
  }

  private calcular(baseId: string, corte: string) {
    if (!this.base || this.base.id !== baseId)
      throw new Error('La base del almacén no está cargada en el hilo');
    const k = corte;
    const previo = this.cache.get(k);
    if (previo) {
      this.cache.delete(k);
      this.cache.set(k, previo);
      return previo;
    }
    const base = this.base.base;
    const { m, filas } = calcularCorte(base, corte);
    const calculadoEn = ahoraMexico();
    const { existencias, devoluciones } = paraPlataforma(filas);
    const sin = existencias.filter((f) => f.costo === null);
    const resultado: ResultadoConsulta = {
      corte,
      calculadoEn,
      titulo: `Inventario al corte del ${fechaLarga(corte)}`,
      fuente: `Maximo de Abent 3T, leído el ${dia(base.fuente.inicio)} de ${base.fuente.inicio.slice(11, 16)} a ${base.fuente.fin.slice(11, 16)} (hora de México); calculado al momento en la plataforma.`,
      totales: {
        pesos: existencias.reduce((s, f) => s + (f.importePesos ?? 0), 0),
        pesosOc: existencias.reduce((s, f) => s + (f.importePesosOc ?? 0), 0),
        articulos: new Set(existencias.map((f) => f.parte)).size,
        unidades: r4(existencias.reduce((s, f) => s + f.cantidad, 0)),
        sinValuarArticulos: new Set(sin.map((f) => f.parte)).size,
        sinValuarUnidades: r4(sin.reduce((s, f) => s + f.cantidad, 0)),
      },
      ubicaciones: ubicacionesDe(m, filas),
      ubicacionesMaximo: [...m.ubicaciones.keys()],
      notas: notasConsulta(base, m, filas, calculadoEn),
      existencias,
      devoluciones,
      devolucionesPorMes: filas.dev.porMes,
      desdeDevoluciones: filas.desde,
      negativos: filas.negativos.map((x) => ({
        almacen: x.loc,
        parte: x.art,
        descripcion: x.descripcion,
        saldo: x.saldo,
        unidad: x.unidad,
      })),
    };
    const nuevo = { m, filas, resultado };
    this.cache.set(k, nuevo);
    for (const viejo of this.cache.keys()) {
      if (this.cache.size <= CORTES_EN_CACHE) break;
      this.cache.delete(viejo);
    }
    return nuevo;
  }

  consulta(baseId: string, corte: string): ResultadoConsulta {
    return this.calcular(baseId, corte).resultado;
  }

  async excel(baseId: string, corte: string): Promise<ExcelConsulta> {
    const { m, filas, resultado } = this.calcular(baseId, corte);
    const archivo = await excelConsulta(
      this.base!.base,
      m,
      filas,
      resultado.calculadoEn,
    );
    return { nombre: nombreExcel(corte), archivo };
  }
}

/**
 * Las ubicaciones del corte, como las del paquete de un corte cargado: las que
 * tienen existencias y las que solo aparecen en las devoluciones, por grupo y
 * clave.
 */
function ubicacionesDe(m: Modelo, filas: Filas): Ubicacion[] {
  const claves = new Set([
    ...filas.ubicaciones.map((u) => u.clave),
    ...filas.dev.lineas.map((l) => l.almacen),
  ]);
  const orden = GRUPOS as readonly string[];
  return [...claves]
    .map((clave) => {
      const l = m.ubicaciones.get(clave);
      return {
        clave,
        descripcion: (l?.DESCRIPTION ?? '').trim(),
        tipo: (l?.TYPE ?? '').trim(),
        grupo: m.grupoDe(clave),
      };
    })
    .sort(
      (a, b) =>
        orden.indexOf(a.grupo) - orden.indexOf(b.grupo) ||
        a.clave.localeCompare(b.clave),
    );
}
