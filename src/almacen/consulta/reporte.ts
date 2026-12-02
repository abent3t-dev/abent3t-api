/**
 * Almacén — las filas del reporte a un corte (las hojas del Excel) y su forma
 * para la plataforma (la misma de un corte cargado, para que la página no
 * cambie). Es el armar() de documentation/inventario_henry/reporte.js, sin la
 * conciliación con su FIFO, que solo aplica al corte del 9-nov (su FIFO es del
 * 10-nov).
 */
import type { Base } from './base';
import {
  CENTRAL,
  clave,
  crearModelo,
  red,
  type Capa,
  type Modelo,
  type OrigenCapa,
  type Recepcion,
  type SaldoNegativo,
} from './calculo';
import { crearCatalogos, type Catalogos, type Ubicacion } from './catalogos';
import {
  analizarDevoluciones,
  desdeDe,
  type ArticuloDev,
  type Devoluciones,
} from './devoluciones';

/** La versión del cálculo (la del Excel que se entregó). */
export const VERSION_REPORTE = 2;

export const ORIGEN: Record<OrigenCapa, string> = {
  entrada: 'Recepción',
  devolución: 'Devolución al almacén',
  'entrada de salida directa': 'Recepción de salida directa',
  'entrada de otro almacén': 'Recepción a otro almacén',
  'sin entrada': 'Sin entrada con costo',
};
export const SIN_ENTRADA = ORIGEN['sin entrada'];

const MESES = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];
/** '2026-10-05T15:50:00' → '05-oct-2026'. */
export const dia = (f: string) =>
  f
    ? `${f.slice(8, 10)}-${MESES[Number(f.slice(5, 7)) - 1]}-${f.slice(0, 4)}`
    : '';
/** '2026-10' → 'oct-2026'. */
export const mesAnio = (f: string) =>
  f ? `${MESES[Number(f.slice(5, 7)) - 1]}-${f.slice(0, 4)}` : '';
const porClave = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Lo común de una fila de existencias o de lo que va sin costo. */
interface FilaBase {
  parte: string;
  descripcion: string;
  almacen: string;
  fisico: string;
  cantidad: number;
  unidad: string;
  origen: string;
  saldo: number;
  herramienta: boolean;
  enSuInventario: boolean | null;
  devueltoOct: number | null;
  ubicDescripcion: string;
  grupo: string;
  clasificacion: string;
}

/** Hoja "Existencias al corte": lo que queda de una entrada, valuado. */
export interface FilaExistencia extends FilaBase {
  /** La recepción (no va en las devoluciones al almacén). */
  rid?: number;
  costo: number;
  moneda: string;
  fecha: string;
  captura: string;
  tc: number;
  fuenteTc: string;
  tcOC: number;
  fuenteTcOC: string;
  oc: string;
  unidadEntrada: string;
  nota: string;
}

/** Hoja "Sin costo": por artículo y almacén. */
export interface FilaSinCosto extends FilaBase {
  costo: null;
  motivo: string;
  llego: string;
  nota: string;
}

export interface FilaEntrada {
  parte: string;
  descripcion: string;
  fecha: string;
  captura: string;
  tipo: string;
  oc: string;
  destino: string;
  directa: boolean;
  costo: number;
  moneda: string;
  cantidad: number;
  unidad: string;
  unidadEntrada: string;
  tc: number;
  tcOC: number;
  queda: number | null;
  donde: string;
  id: number;
}

export interface FilaSalida {
  parte: string;
  descripcion: string;
  fecha: string;
  captura: string;
  tipo: string;
  almacen: string;
  cantidad: number;
  costoUSD: number;
  tc: number;
  ot: string;
  id: number;
}

export interface ResumenUbicacion extends Ubicacion {
  articulos: number;
  unidades: number;
  conCosto: number;
  pesos: number;
  pesosOC: number;
  articulosSin: number;
  sin: number;
  partes: string[];
  partesSin: string[];
}

export interface Filas {
  corte: string;
  existencias: FilaExistencia[];
  sinCosto: FilaSinCosto[];
  entradas: FilaEntrada[];
  salidas: FilaSalida[];
  dev: Devoluciones;
  ubicaciones: ResumenUbicacion[];
  /** Lo que el cálculo deja en negativo al corte: no entra en el reporte y se avisa. */
  negativos: (SaldoNegativo & { descripcion: string; unidad: string })[];
  /** Desde cuándo van las devoluciones sin OT y la columna de lo que regresó (el día 1 del mes anterior al corte). */
  desde: string;
}

const PIEZA = new Set(['UN', 'PIEZ', 'PIEZA', 'PZA', 'PZ', 'PZS']);
const COMO_EXISTENCIA: Record<string, string> = {
  'recepción ligada': 'con la recepción de la que salió',
  'mismo costo en dólares': 'con la recepción del mismo costo en dólares',
  'recepción más reciente del artículo':
    'sin recepción ligada, con la recepción más reciente del artículo',
};

/** Las filas de cada hoja al corte, sin formato. */
export function armar(base: Base, m: Modelo, cat: Catalogos): Filas {
  const { t } = base;
  const { capas } = m.cubrirTodo();
  const desde = desdeDe(m.corte);
  // Unidades de cada artículo que regresaron a cada almacén desde el día 1 del mes anterior al corte hasta el corte: todas las devoluciones.
  const devueltoOct = new Map<string, number>();
  for (const u of t.MATUSETRANS)
    if (
      u.ISSUETYPE === 'RETURN' &&
      u.STORELOC &&
      u.ACTUALDATE >= desde &&
      u.ACTUALDATE <= m.corte
    ) {
      const k = clave(u.ITEMNUM, u.STORELOC);
      devueltoOct.set(k, red((devueltoOct.get(k) || 0) + u.QUANTITY));
    }
  // Unidad de la entrada distinta de la del almacén y sin factor de conversión (UN y PIEZ son lo mismo).
  const otraUnidad = (e: Recepcion, a: string, loc: string) => {
    const x = e.unidad.trim().toUpperCase(),
      y = cat.unidad(a, loc).toUpperCase();
    return (
      !!x &&
      !!y &&
      x !== y &&
      !(PIEZA.has(x) && PIEZA.has(y)) &&
      e.conversion === 1
    );
  };
  const notaUnidad = (e: Recepcion, a: string, loc: string) =>
    otraUnidad(e, a, loc)
      ? ` La entrada se recibió en ${e.unidad} y el almacén cuenta en ${cat.unidad(a, loc)}, sin factor de conversión: revisar en el conteo.`
      : '';

  // 1. Existencias al corte (lo que tiene costo) y Sin costo. Por grupo y almacén (CENTRAL primero), artículo y capa, en el orden del cálculo.
  const existencias: FilaExistencia[] = [];
  const sinPorPar = new Map<
    string,
    {
      base: FilaBase;
      cantidad: number;
      motivos: Set<string>;
      llego: string[];
      devCero: NonNullable<Capa['u']>[];
    }
  >();
  const orden = capas
    .map((c, i) => ({ c, i }))
    .sort(
      (x, y) =>
        cat.ordenUbicacion(x.c.loc, y.c.loc) ||
        porClave(x.c.art, y.c.art) ||
        x.i - y.i,
    );
  for (const { c } of orden) {
    const a = c.art,
      loc = c.loc,
      ub = cat.ubicacion(loc);
    const fila: FilaBase = {
      parte: a,
      descripcion: cat.descripcion(a),
      almacen: loc,
      fisico: cat.fisico(a, loc),
      cantidad: red(c.cantidad),
      unidad: cat.unidad(a, loc),
      origen: ORIGEN[c.origen],
      saldo: c.saldo,
      herramienta: cat.herramienta(a),
      enSuInventario: cat.enSuInventario(a, loc),
      devueltoOct: devueltoOct.get(clave(a, loc)) || null,
      ubicDescripcion: ub.descripcion,
      grupo: ub.grupo,
      clasificacion: cat.clasificacion(a),
    };
    if (c.origen === 'sin entrada') {
      const k = clave(a, loc);
      const s = sinPorPar.get(k) || {
        base: fila,
        cantidad: 0,
        motivos: new Set<string>(),
        llego: c.llego || [],
        devCero: [],
      };
      s.cantidad = red(s.cantidad + c.cantidad);
      if (c.motivo) s.motivos.add(c.motivo);
      if (c.u) s.devCero.push(c.u);
      sinPorPar.set(k, s);
      continue;
    }
    if (c.e) {
      const e = c.e;
      const aj = e.ajustes[0];
      const nota = c.enZona
        ? `Se recibió el ${dia(e.fecha)} y al corte seguía en la zona de recepción, sin pasar a un almacén.`
        : c.origen === 'entrada de salida directa'
          ? `Se recibió como salida directa${e.r.REFWO ? ` a la OT ${e.r.REFWO}` : ''} y después entró al almacén con ${aj.TRANSTYPE === 'INSERTITEM' ? 'un alta' : 'un ajuste de saldo'} en ${aj.STORELOC} el ${dia(aj.TRANSDATE)}.`
          : c.origen === 'entrada de otro almacén'
            ? `Llegó a ${e.destino}; no se ve en Maximo su traslado a ${loc}.`
            : loc !== CENTRAL && !e.destinos.includes(loc)
              ? `Se recibió en ${e.destino} y llegó a ${loc} por traslados.`
              : '';
      existencias.push({
        ...fila,
        rid: e.id,
        costo: e.costo,
        moneda: e.moneda,
        fecha: e.fecha,
        captura: e.captura,
        tc: e.tcDia.tc,
        fuenteTc: e.tcDia.fuente,
        tcOC: e.tcOC.tc,
        fuenteTcOC: e.tcOC.fuente,
        oc: e.oc,
        unidadEntrada: e.unidad,
        nota: (nota + notaUnidad(e, a, loc)).trim(),
      });
    } else {
      const u = c.u!,
        b = c.base;
      const tcU = m.tcDia('USD', u.ACTUALDATE);
      const como = COMO_EXISTENCIA[c.como ?? ''];
      existencias.push({
        ...fila,
        ...(b
          ? {
              costo: b.costo,
              moneda: b.moneda,
              fecha: b.fecha,
              captura: b.captura,
              tc: b.tcDia.tc,
              fuenteTc: b.tcDia.fuente,
              tcOC: b.tcOC.tc,
              fuenteTcOC: b.tcOC.fuente,
              oc: b.oc,
              unidadEntrada: b.unidad,
              nota: `Regresó al almacén el ${dia(u.ACTUALDATE)}${u.UNITCOST > 0 ? '' : ' (Maximo la tiene en 0)'}; se valúa ${como}.${notaUnidad(b, a, loc)}`,
            }
          : {
              costo: u.UNITCOST,
              moneda: 'USD',
              fecha: u.ACTUALDATE,
              captura: u.TRANSDATE,
              tc: tcU.tc,
              fuenteTc: tcU.fuente,
              tcOC: u.EXCHANGERATE2 > 1 ? u.EXCHANGERATE2 : tcU.tc,
              fuenteTcOC:
                u.EXCHANGERATE2 > 1
                  ? 'No hay OC: el que Maximo guarda en la devolución (el del día)'
                  : `No hay OC: ${tcU.fuente}`,
              oc: '',
              unidadEntrada: '',
              nota: `Regresó al almacén el ${dia(u.ACTUALDATE)}; el artículo no tiene recepciones y se valúa con su costo en dólares en Maximo.`,
            }),
      });
    }
  }
  // Sin costo: una fila por artículo y almacén, con el motivo y cómo llegó el saldo (sin asignarle costo, como pidió Mariana).
  const sinCosto: FilaSinCosto[] = [];
  for (const s of sinPorPar.values()) {
    const loc = s.base.almacen;
    const partes: string[] = [];
    for (const u of s.devCero)
      partes.push(
        `Regresó al almacén el ${dia(u.ACTUALDATE)} en 0 en Maximo, y el artículo no tiene recepciones.`,
      );
    if (s.motivos.has('Sin compras en Maximo'))
      partes.push('El artículo no tiene compras en Maximo.');
    if (s.motivos.has('Solo compras de salida directa'))
      partes.push(
        'Sus compras en Maximo fueron de salida directa: se entregaron a una orden de trabajo sin pasar por un almacén.',
      );
    if (s.motivos.has('Sus compras no alcanzan'))
      partes.push(
        'Sus recepciones ya cubren su saldo en este u otros almacenes.',
      );
    if (s.llego.length) partes.push(`Entró a ${loc} ${s.llego.join(', ')}.`);
    else
      partes.push(
        'Maximo no tiene un alta, un ajuste, un traslado ni un movimiento de activo que explique ese saldo.',
      );
    sinCosto.push({
      ...s.base,
      costo: null,
      cantidad: s.cantidad,
      origen: SIN_ENTRADA,
      motivo: [...s.motivos].join(' y '),
      llego: s.llego.join(', '),
      nota: partes.join(' '),
    });
  }
  const valorPar = new Map<string, number>();
  for (const x of existencias) {
    const k = clave(x.parte, x.almacen);
    valorPar.set(
      k,
      red((valorPar.get(k) || 0) + x.costo * x.cantidad * x.tc, 6),
    );
  }

  // 2. Entradas: todas las recepciones hasta el corte, con sus devoluciones al proveedor y cancelaciones, y lo que queda de cada una.
  const queda = new Map<number, number>(),
    donde = new Map<number, Map<string, number>>();
  for (const x of existencias)
    if (x.rid && x.origen !== ORIGEN['devolución']) {
      queda.set(x.rid, red((queda.get(x.rid) || 0) + x.cantidad));
      const d = donde.get(x.rid) || new Map<string, number>();
      d.set(x.almacen, red((d.get(x.almacen) || 0) + x.cantidad));
      donde.set(x.rid, d);
    }
  const entradas: FilaEntrada[] = [];
  for (const e of [...m.recepciones].sort(
    (x, y) => x.fecha.localeCompare(y.fecha) || x.id - y.id,
  )) {
    const d = donde.get(e.id);
    // Las compras sin número de artículo (servicios y material directo a una OT) van sin parte y con su propia descripción.
    const parte = e.r.ITEMNUM.trim(),
      descripcion = parte ? cat.descripcion(parte) : e.r.DESCRIPTION.trim();
    const comun = {
      parte,
      descripcion,
      oc: e.oc,
      directa: e.directa,
      costo: e.costo,
      moneda: e.moneda,
      unidad: cat.unidad(e.art, CENTRAL) || e.unidad,
      unidadEntrada: e.unidad,
      tc: e.tcDia.tc,
      tcOC: e.tcOC.tc,
    };
    entradas.push({
      ...comun,
      fecha: e.fecha,
      captura: e.captura,
      tipo: 'Recepción',
      destino: e.destino || '-',
      cantidad: e.recibido,
      queda: queda.get(e.id) || 0,
      donde: d
        ? [...d]
            .sort((x, y) => cat.ordenUbicacion(x[0], y[0]))
            .map(([l, q]) => `${l} ${q.toLocaleString('en-US')}`)
            .join('; ')
        : '',
      id: e.id,
    });
    for (const x of (m.porRef.get(e.id) || []).filter(
      (x) =>
        ['RETURN', 'VOIDRECEIPT'].includes(x.ISSUETYPE) &&
        x.TRANSDATE <= m.corte,
    ))
      entradas.push({
        ...comun,
        fecha: x.ACTUALDATE,
        captura: x.TRANSDATE,
        tipo:
          x.ISSUETYPE === 'RETURN'
            ? 'Devolución al proveedor'
            : 'Cancelación de recepción',
        destino: x.TOSTORELOC || '-',
        cantidad: x.QUANTITY,
        queda: null,
        donde: '',
        id: x.MATRECTRANSID,
      });
  }

  // 3. Salidas: salidas y devoluciones al almacén hasta el corte, como las valúa Maximo (su costo en dólares, en pesos al tipo del día).
  // "Salida directa de una recepción" solo si la recepción ligada es de salida directa. Una devolución sin almacén es la de una compra
  // de salida directa al proveedor, no una devolución al almacén.
  const recepcionDirecta = new Set(
    t.MATRECTRANS.filter((r) => r.ISSUE === true).map((r) => r.MATRECTRANSID),
  );
  const salidas: FilaSalida[] = t.MATUSETRANS.filter(
    (u) => ['ISSUE', 'RETURN'].includes(u.ISSUETYPE) && u.ACTUALDATE <= m.corte,
  )
    .sort(
      (x, y) =>
        x.ACTUALDATE.localeCompare(y.ACTUALDATE) ||
        x.MATUSETRANSID - y.MATUSETRANSID,
    )
    .map((u) => {
      const tcD = m.tcDia('USD', u.ACTUALDATE);
      const parte = u.ITEMNUM.trim();
      return {
        parte,
        descripcion: parte ? cat.descripcion(parte) : u.DESCRIPTION.trim(),
        fecha: u.ACTUALDATE,
        captura: u.TRANSDATE,
        tipo:
          u.ISSUETYPE === 'ISSUE'
            ? recepcionDirecta.has(u.MATRECTRANSID)
              ? 'Salida directa de una recepción'
              : 'Salida'
            : u.STORELOC
              ? 'Devolución al almacén'
              : 'Devolución al proveedor (compra de salida directa)',
        almacen: u.STORELOC || '-',
        cantidad: u.QUANTITY,
        costoUSD: u.UNITCOST,
        tc: u.EXCHANGERATE2 > 1 ? u.EXCHANGERATE2 : tcD.tc,
        ot: (u.REFWO || u.WONUM).trim(),
        id: u.MATUSETRANSID,
      };
    });

  // 4. Devoluciones sin orden de trabajo y el resumen por almacén.
  const dev = analizarDevoluciones(
    base,
    m,
    cat,
    (a, loc) => valorPar.get(clave(a, loc)) ?? null,
  );
  const porUbicacion = new Map<
    string,
    Ubicacion & {
      arts: Set<string>;
      artsSin: Set<string>;
      unidades: number;
      conCosto: number;
      pesos: number;
      pesosOC: number;
      sin: number;
    }
  >();
  const de = (loc: string) => {
    let f = porUbicacion.get(loc);
    if (!f) {
      f = {
        ...cat.ubicacion(loc),
        arts: new Set(),
        artsSin: new Set(),
        unidades: 0,
        conCosto: 0,
        pesos: 0,
        pesosOC: 0,
        sin: 0,
      };
      porUbicacion.set(loc, f);
    }
    return f;
  };
  for (const x of existencias) {
    const f = de(x.almacen);
    f.arts.add(x.parte);
    f.unidades = red(f.unidades + x.cantidad);
    f.conCosto = red(f.conCosto + x.cantidad);
    f.pesos += x.costo * x.cantidad * x.tc;
    f.pesosOC += x.costo * x.cantidad * x.tcOC;
  }
  for (const x of sinCosto) {
    const f = de(x.almacen);
    f.arts.add(x.parte);
    f.unidades = red(f.unidades + x.cantidad);
    f.artsSin.add(x.parte);
    f.sin = red(f.sin + x.cantidad);
  }
  const ubicaciones = [...porUbicacion.values()]
    .sort((a, b) => cat.ordenUbicacion(a.clave, b.clave))
    .map(({ arts, artsSin, ...f }) => ({
      ...f,
      articulos: arts.size,
      articulosSin: artsSin.size,
      pesos: red(f.pesos, 6),
      pesosOC: red(f.pesosOC, 6),
      partes: [...arts],
      partesSin: [...artsSin],
    }));
  return {
    corte: m.corte,
    existencias,
    sinCosto,
    entradas,
    salidas,
    dev,
    ubicaciones,
    negativos: m.negativos.map((x) => ({
      ...x,
      descripcion: cat.descripcion(x.art),
      unidad: cat.unidad(x.art, x.loc),
    })),
    desde,
  };
}

/** El modelo, los catálogos y las filas de un corte, de una vez. */
export function calcularCorte(base: Base, corte: string) {
  const m = crearModelo(base, corte);
  const cat = crearCatalogos(base, m);
  return { m, cat, filas: armar(base, m, cat) };
}

// --- La forma de la plataforma: la misma que arma exportar.js desde el Excel de un corte cargado (almacen-carga.ts).

const txt = (v: string | null | undefined) => {
  const s = (v ?? '').trim();
  return s === '' ? null : s;
};

export interface ExistenciaPlataforma {
  orden: number;
  parte: string;
  descripcion: string;
  almacen: string;
  almacenFisico: string | null;
  clasificacion: string | null;
  costo: number | null;
  moneda: string | null;
  cantidad: number;
  unidad: string | null;
  fechaEntrada: string | null;
  fechaCaptura: string | null;
  tipoCambio: number | null;
  importePesos: number | null;
  tipoCambioOc: number | null;
  importePesosOc: number | null;
  origen: string;
  oc: string | null;
  fuenteTc: string | null;
  fuenteTcOc: string | null;
  saldoArticulo: number;
  regresaronRecientes: number | null;
  herramienta: boolean;
  enSuInventario: boolean | null;
  unidadEntrada: string | null;
  nota: string | null;
  motivo: string | null;
  comoLlego: string | null;
}

export interface DevolucionPlataforma {
  orden: number;
  fecha: string;
  fechaCaptura: string | null;
  documento: string | null;
  documentoDescripcion: string | null;
  almacen: string;
  anaquel: string | null;
  parte: string;
  descripcion: string;
  cantidad: number;
  unidad: string | null;
  costoMaximoUsd: number;
  costo: number | null;
  moneda: string | null;
  tipoCambio: number | null;
  importePesos: number | null;
  tipoCambioOc: number | null;
  importePesosOc: number | null;
  valuacion: string | null;
  oc: string | null;
  observacion: string | null;
  marcas: string[];
  salioAntes: number | null;
  salio12m: number | null;
  ultimaSalida: string | null;
  otUltimaSalida: string | null;
  saldoAlmacen: number | null;
  saldoOtras: number | null;
}

/** Las existencias (primero lo que tiene costo, en el orden de la hoja) y las devoluciones, como las guarda un corte cargado. */
export function paraPlataforma(filas: Filas): {
  existencias: ExistenciaPlataforma[];
  devoluciones: DevolucionPlataforma[];
} {
  const existencias: ExistenciaPlataforma[] = [];
  for (const x of filas.existencias)
    existencias.push({
      orden: existencias.length + 1,
      parte: x.parte,
      descripcion: x.descripcion,
      almacen: x.almacen,
      almacenFisico: txt(x.fisico),
      clasificacion: txt(x.clasificacion),
      costo: x.costo,
      moneda: txt(x.moneda),
      cantidad: x.cantidad,
      unidad: txt(x.unidad),
      fechaEntrada: x.fecha || null,
      fechaCaptura: x.captura || null,
      tipoCambio: x.tc,
      importePesos: x.costo * x.cantidad * x.tc,
      tipoCambioOc: x.tcOC,
      importePesosOc: x.costo * x.cantidad * x.tcOC,
      origen: x.origen,
      oc: txt(x.oc),
      fuenteTc: txt(x.fuenteTc),
      fuenteTcOc: txt(x.fuenteTcOC),
      saldoArticulo: x.saldo,
      regresaronRecientes: x.devueltoOct,
      herramienta: x.herramienta,
      enSuInventario: x.enSuInventario,
      unidadEntrada: txt(x.unidadEntrada),
      nota: txt(x.nota),
      motivo: null,
      comoLlego: null,
    });
  for (const x of filas.sinCosto)
    existencias.push({
      orden: existencias.length + 1,
      parte: x.parte,
      descripcion: x.descripcion,
      almacen: x.almacen,
      almacenFisico: txt(x.fisico),
      clasificacion: txt(x.clasificacion),
      costo: null,
      moneda: null,
      cantidad: x.cantidad,
      unidad: txt(x.unidad),
      fechaEntrada: null,
      fechaCaptura: null,
      tipoCambio: null,
      importePesos: null,
      tipoCambioOc: null,
      importePesosOc: null,
      origen: SIN_ENTRADA,
      oc: null,
      fuenteTc: null,
      fuenteTcOc: null,
      saldoArticulo: x.saldo,
      regresaronRecientes: null,
      herramienta: x.herramienta,
      enSuInventario: x.enSuInventario,
      unidadEntrada: null,
      nota: txt(x.nota),
      motivo: txt(x.motivo),
      comoLlego: txt(x.llego),
    });
  const dt = filas.dev.totales;
  const porArt = new Map<string, ArticuloDev>(
    filas.dev.articulos.map((a) => [a.parte, a]),
  );
  const devoluciones = filas.dev.lineas.map((x, i): DevolucionPlataforma => {
    const a = porArt.get(x.parte);
    return {
      orden: i + 1,
      fecha: x.fecha,
      fechaCaptura: x.captura || null,
      // Sin la descarga de apoyo, el documento es su identificador interno: "id 17442", para que no se busque en Maximo como número.
      documento: dt.conDocumentos
        ? txt(x.documento)
        : x.documento
          ? `id ${x.documento}`
          : null,
      documentoDescripcion:
        dt.lineasConDescripcion > 0 ? txt(x.docDescripcion) : null,
      almacen: x.almacen,
      anaquel: txt(x.anaquel),
      parte: x.parte,
      descripcion: x.descripcion,
      cantidad: x.cantidad,
      unidad: txt(x.unidad),
      costoMaximoUsd: x.costoUSD,
      costo: x.costo,
      moneda: txt(x.moneda),
      tipoCambio: x.tc,
      importePesos: x.costo === null ? null : x.costo * x.cantidad * x.tc!,
      tipoCambioOc: x.tcOC,
      importePesosOc: x.costo === null ? null : x.costo * x.cantidad * x.tcOC!,
      valuacion: txt(x.como),
      oc: txt(x.oc),
      observacion: dt.lineasConObservacion > 0 ? txt(x.observacion) : null,
      marcas: x.marcas,
      // || 0: sin el -0 que deja restar salidas (en JSON da igual; en las pruebas, no).
      salioAntes: a ? a.salio || 0 : null,
      salio12m: a ? a.salio12 || 0 : null,
      ultimaSalida: a ? a.ultimaSalida : null,
      otUltimaSalida: a ? txt(a.otUltima) : null,
      saldoAlmacen: a ? a.saldo : null,
      saldoOtras: a ? a.otras : null,
    };
  });
  return { existencias, devoluciones };
}
