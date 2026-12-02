/**
 * Almacén — las devoluciones al almacén sin orden de trabajo (pedido de
 * Mariana del 25-nov). Es el de documentation/inventario_henry/devoluciones.js.
 *
 * Sin OT: una devolución (RETURN) a un almacén, sin orden de trabajo (REFWO ni
 * WONUM) y sin salida ligada (ISSUEID). Las que no traen almacén no son
 * devoluciones al almacén: son devoluciones al proveedor de compras de salida
 * directa (31 de 2020 a 2024, que la versión 2 del Excel contaba). El detalle
 * va del día 1 del mes anterior al corte hasta el corte (en el del 9-nov, del
 * 1-oct-2026, lo que pidió Mariana), de todas las ubicaciones; la serie por
 * mes, desde 2019. No usa campos de personas.
 */
import type { Base, Salida } from './base';
import type { Catalogos } from './catalogos';
import { agrupa, clave, red, type Modelo } from './calculo';

export const MARCAS = {
  nunca: 'Nunca había salido del almacén',
  mas: 'Regresó más de lo que había salido',
  cero: 'Costo 0 en Maximo',
  otra: 'También tiene saldo en otra ubicación',
} as const;

/** Desde cuándo va el detalle para un corte: el día 1 del mes anterior ('2026-11-09T08:00:00' → '2026-10-01T00:00:00'). */
export function desdeDe(corte: string): string {
  const y = Number(corte.slice(0, 4)),
    m = Number(corte.slice(5, 7));
  const [a, b] = m === 1 ? [y - 1, 12] : [y, m - 1];
  return `${a}-${String(b).padStart(2, '0')}-01T00:00:00`;
}

export const sinOT = (u: Salida) =>
  u.ISSUETYPE === 'RETURN' &&
  !!u.STORELOC.trim() &&
  !u.REFWO.trim() &&
  !u.WONUM.trim() &&
  !u.ISSUEID;
const conSalidaLigada = (u: Salida) =>
  u.ISSUETYPE === 'RETURN' &&
  !!u.STORELOC.trim() &&
  !u.REFWO.trim() &&
  !u.WONUM.trim() &&
  !!u.ISSUEID &&
  u.QUANTITY > 0;
const dias = (f: string) => Date.parse(`${f.slice(0, 10)}T00:00:00Z`) / 864e5;

const COMO = {
  'recepción ligada': 'Con la recepción de la que salió',
  'mismo costo en dólares': 'Con la recepción del mismo costo en dólares',
  'recepción más reciente del artículo':
    'Con la recepción más reciente del artículo',
} as Record<string, string>;
const SIN_COSTO_DEV =
  'Sin costo: el artículo no tiene recepciones y Maximo la tiene en 0';

export interface LineaDev {
  id: number;
  fecha: string;
  captura: string;
  documentoId: number | null;
  /** El número del documento de uso; sin la descarga de apoyo, su identificador interno (INVUSEID). */
  documento: string;
  docDescripcion: string;
  lineaId: number | null;
  observacion: string;
  almacen: string;
  anaquel: string;
  parte: string;
  descripcion: string;
  cantidad: number;
  unidad: string;
  costoUSD: number;
  importeUSD: number;
  costoCero: boolean;
  costo: number | null;
  moneda: string;
  tc: number | null;
  tcOC: number | null;
  como: string;
  oc: string;
  fechaBase: string | null;
  pesos: number | null;
  pesosOC: number | null;
  marcas: string[];
}

export interface ArticuloDev {
  parte: string;
  descripcion: string;
  almacenes: string;
  lineas: number;
  devuelto: number;
  unidad: string;
  primera: string;
  ultimaDev: string;
  salio: number;
  salio12: number;
  ultimaSalida: string | null;
  otUltima: string;
  almacenUltima: string;
  saldo: number;
  otras: number;
  regresoDelSaldo: number | null;
  pesos: number;
  pesosOC: number;
  valorInventario: number | null;
  marcas: string[];
}

export type Devoluciones = ReturnType<typeof analizarDevoluciones>;

/** valorEnInventario(parte, almacén): el importe en pesos del artículo en ese almacén al corte (para el análisis). */
export function analizarDevoluciones(
  base: Base,
  m: Modelo,
  cat: Catalogos,
  valorEnInventario: (a: string, loc: string) => number | null,
) {
  const { t } = base;
  const DESDE = desdeDe(m.corte);
  const todas = t.MATUSETRANS.filter(
    (u) => sinOT(u) && u.ACTUALDATE <= m.corte && u.QUANTITY > 0,
  );
  const periodo = todas
    .filter((u) => u.ACTUALDATE >= DESDE)
    .sort(
      (a, b) =>
        a.ACTUALDATE.localeCompare(b.ACTUALDATE) ||
        a.INVUSEID - b.INVUSEID ||
        a.MATUSETRANSID - b.MATUSETRANSID,
    );
  const docs = new Map((base.apoyo?.INVUSE ?? []).map((d) => [d.INVUSEID, d]));
  const lineasDoc = new Map(
    (base.apoyo?.INVUSELINE ?? []).map((l) => [l.INVUSELINEID, l]),
  );
  // Las salidas del almacén (no las directas de una recepción), por artículo, para compararlas con lo que regresó.
  const salidasPorArt = agrupa(
    t.MATUSETRANS.filter(
      (u) => u.ISSUETYPE === 'ISSUE' && u.STORELOC && u.ACTUALDATE <= m.corte,
    ).sort(
      (a, b) =>
        a.ACTUALDATE.localeCompare(b.ACTUALDATE) ||
        a.MATUSETRANSID - b.MATUSETRANSID,
    ),
    (u) => u.ITEMNUM,
  );
  const saldoEn = (a: string, loc: string) => m.saldo.get(clave(a, loc)) || 0;
  const saldoOtras = (a: string, locs: string[]) =>
    red(
      [...m.saldo]
        .filter(
          ([k, q]) =>
            q > 0 && k.startsWith(`${a}|`) && !locs.includes(k.split('|')[1]),
        )
        .reduce((s, [, q]) => s + q, 0),
    );

  // 1. Cada línea, valuada como en la hoja de existencias: con la recepción de la que salió, la del mismo costo en dólares o la más
  // reciente del artículo; si el artículo no tiene recepciones, con su costo en dólares en Maximo; si es 0, sin costo.
  const lineas: LineaDev[] = periodo.map((u) => {
    const a = u.ITEMNUM,
      loc = u.STORELOC;
    const d = m.baseDevolucion(u, m.recPorArt.get(a) || []);
    let v: {
      costo: number;
      moneda: string;
      tc: number;
      tcOC: number;
      como: string;
      oc: string;
      fechaBase: string | null;
    } | null = null;
    if (d && d.base)
      v = {
        costo: d.base.costo,
        moneda: d.base.moneda,
        tc: d.base.tcDia.tc,
        tcOC: d.base.tcOC.tc,
        como: COMO[d.como],
        oc: d.base.oc,
        fechaBase: d.base.fecha,
      };
    else if (d) {
      const tcU = m.tcDia('USD', u.ACTUALDATE);
      v = {
        costo: u.UNITCOST,
        moneda: 'USD',
        tc: tcU.tc,
        tcOC: u.EXCHANGERATE2 > 1 ? u.EXCHANGERATE2 : tcU.tc,
        como: 'Con su costo en dólares en Maximo (el artículo no tiene recepciones)',
        oc: '',
        fechaBase: null,
      };
    }
    const doc = docs.get(u.INVUSEID),
      lin = lineasDoc.get(u.INVUSELINEID);
    const q = u.QUANTITY;
    return {
      id: u.MATUSETRANSID,
      fecha: u.ACTUALDATE,
      captura: u.TRANSDATE,
      documentoId: u.INVUSEID || null,
      documento:
        (doc?.INVUSENUM ?? '').trim() || (u.INVUSEID ? String(u.INVUSEID) : ''),
      docDescripcion: (doc?.DESCRIPTION ?? '').trim(),
      lineaId: u.INVUSELINEID || null,
      // La observación: la de la línea del documento (descarga de apoyo) o, si no, la nota del movimiento (MEMO).
      observacion: (lin?.REMARK ?? '').trim() || u.MEMO.trim(),
      almacen: loc,
      anaquel: u.BINNUM.trim(),
      parte: a,
      descripcion: cat.descripcion(a),
      cantidad: q,
      unidad: cat.unidad(a, loc),
      costoUSD: u.UNITCOST,
      importeUSD: red(u.UNITCOST * q, 6),
      costoCero: !(u.UNITCOST > 0),
      costo: v ? v.costo : null,
      moneda: v ? v.moneda : '',
      tc: v ? v.tc : null,
      tcOC: v ? v.tcOC : null,
      como: v ? v.como : SIN_COSTO_DEV,
      oc: v ? v.oc : '',
      fechaBase: v ? v.fechaBase : null,
      pesos: v ? red(v.costo * q * v.tc, 6) : null,
      pesosOC: v ? red(v.costo * q * v.tcOC, 6) : null,
      marcas: [],
    };
  });

  // 2. Por artículo: lo que regresó contra lo que había salido del almacén antes, la última salida y los saldos al corte.
  const articulos: ArticuloDev[] = [];
  for (const [a, ls] of agrupa(lineas, (l) => l.parte)) {
    const locs = [...new Set(ls.map((l) => l.almacen))].sort(
      cat.ordenUbicacion,
    );
    const primera = ls[0].fecha,
      ultimaDev = ls[ls.length - 1].fecha;
    const antes = (salidasPorArt.get(a) || []).filter(
      (s) => s.ACTUALDATE < primera,
    );
    const salio = red(-antes.reduce((s, x) => s + x.QUANTITY, 0));
    const salio12 = red(
      -antes
        .filter((s) => dias(primera) - dias(s.ACTUALDATE) <= 365)
        .reduce((s, x) => s + x.QUANTITY, 0),
    );
    const ult = antes[antes.length - 1];
    const devuelto = red(ls.reduce((s, l) => s + l.cantidad, 0));
    const saldo = red(locs.reduce((s, l) => s + saldoEn(a, l), 0));
    const otras = saldoOtras(a, locs);
    const marcas: string[] = [];
    if (salio <= 0) marcas.push(MARCAS.nunca);
    else if (devuelto > salio + 1e-9) marcas.push(MARCAS.mas);
    if (ls.some((l) => l.costoCero)) marcas.push(MARCAS.cero);
    if (otras > 0) marcas.push(MARCAS.otra);
    const valor = locs
      .map((l) => valorEnInventario(a, l))
      .filter((x): x is number => x !== null);
    articulos.push({
      parte: a,
      descripcion: cat.descripcion(a),
      almacenes: locs.join(', '),
      lineas: ls.length,
      devuelto,
      unidad: ls[0].unidad,
      primera,
      ultimaDev,
      salio,
      salio12,
      ultimaSalida: ult ? ult.ACTUALDATE : null,
      otUltima: ult ? (ult.REFWO || ult.WONUM).trim() : '',
      almacenUltima: ult ? ult.STORELOC : '',
      saldo,
      otras,
      regresoDelSaldo:
        saldo > 0 ? red(Math.min(devuelto, saldo) / saldo, 4) : null,
      pesos: red(
        ls.reduce((s, l) => s + (l.pesos || 0), 0),
        6,
      ),
      pesosOC: red(
        ls.reduce((s, l) => s + (l.pesosOC || 0), 0),
        6,
      ),
      valorInventario: valor.length
        ? red(
            valor.reduce((s, x) => s + x, 0),
            2,
          )
        : null,
      marcas,
    });
  }
  articulos.sort(
    (x, y) => y.devuelto - x.devuelto || x.parte.localeCompare(y.parte),
  );
  const marcasDe = new Map(articulos.map((x) => [x.parte, x.marcas]));
  for (const l of lineas)
    l.marcas = [
      ...new Set([
        ...(l.costoCero ? [MARCAS.cero] : []),
        ...(marcasDe.get(l.parte) || []).filter((k) => k !== MARCAS.cero),
      ]),
    ];

  // 3. Series: por día y por documento de uso (en el periodo) y por mes (desde 2019).
  const unidades = (ls: { cantidad: number }[]) =>
    red(
      ls.reduce((s, l) => s + l.cantidad, 0),
      4,
    );
  const porDia = [...agrupa(lineas, (l) => l.fecha.slice(0, 10))].map(
    ([dia, ls]) => ({
      dia,
      lineas: ls.length,
      unidades: unidades(ls),
      documentos: new Set(ls.map((l) => l.documento)).size,
    }),
  );
  const porDocumento = [...agrupa(lineas, (l) => l.documento)]
    .map(([documento, ls]) => ({
      documento,
      descripcion: ls[0].docDescripcion,
      fecha: ls[0].fecha,
      almacenes: [...new Set(ls.map((l) => l.almacen))].join(', '),
      lineas: ls.length,
      unidades: unidades(ls),
    }))
    .sort((a, b) => b.lineas - a.lineas || a.fecha.localeCompare(b.fecha));
  const porMes = [...agrupa(todas, (u) => u.ACTUALDATE.slice(0, 7))]
    .map(([mes, us]) => ({
      mes,
      lineas: us.length,
      unidades: red(
        us.reduce((s, u) => s + u.QUANTITY, 0),
        4,
      ),
    }))
    .sort((a, b) => a.mes.localeCompare(b.mes));
  const suma = (ls: LineaDev[], f: (l: LineaDev) => number) =>
    red(
      ls.reduce((s, l) => s + f(l), 0),
      6,
    );
  const central = lineas.filter((l) => l.almacen === 'CENTRAL');
  const enCero = lineas.filter((l) => l.costoCero);
  const totales = {
    lineas: lineas.length,
    unidades: suma(lineas, (l) => l.cantidad),
    articulos: articulos.length,
    documentos: new Set(lineas.map((l) => l.documento)).size,
    centralLineas: central.length,
    centralUnidades: suma(central, (l) => l.cantidad),
    otrasLineas: lineas.length - central.length,
    otrasUnidades: suma(
      lineas.filter((l) => l.almacen !== 'CENTRAL'),
      (l) => l.cantidad,
    ),
    costoCero: enCero.length,
    sinValuar: lineas.filter((l) => l.costo === null).length,
    pesos: suma(lineas, (l) => l.pesos || 0),
    pesosOC: suma(lineas, (l) => l.pesosOC || 0),
    usdMaximo: suma(lineas, (l) => l.importeUSD),
    // De ese valor, lo de las líneas que Maximo tiene en 0 (se valúan con una recepción del artículo; no es un costo que diga Maximo).
    pesosCostoCero: suma(enCero, (l) => l.pesos || 0),
    pesosOCCostoCero: suma(enCero, (l) => l.pesosOC || 0),
    antes: todas.filter((u) => u.ACTUALDATE < DESDE).length,
    primeraFecha: todas.map((u) => u.ACTUALDATE).sort()[0] || null,
    // Las devoluciones sin orden de trabajo pero con su salida ligada no entran (ya se sabe de qué salida vienen).
    conSalidaLigada: t.MATUSETRANS.filter(
      (u) =>
        conSalidaLigada(u) && u.ACTUALDATE >= DESDE && u.ACTUALDATE <= m.corte,
    ).length,
    conSalidaLigadaAntes: t.MATUSETRANS.filter(
      (u) => conSalidaLigada(u) && u.ACTUALDATE < DESDE,
    ).length,
    porMarca: Object.fromEntries(
      Object.values(MARCAS).map((k) => [
        k,
        articulos.filter((x) => x.marcas.includes(k)).length,
      ]),
    ),
    conDocumentos: !!base.apoyo?.INVUSE.length,
    // Las columnas que traen algo: sin la descarga de apoyo, la descripción del documento va vacía y la observación solo sale del MEMO.
    lineasConDescripcion: lineas.filter((l) => l.docDescripcion).length,
    lineasConObservacion: lineas.filter((l) => l.observacion).length,
  };
  return {
    lineas,
    articulos,
    porDia,
    porDocumento,
    porMes,
    totales,
    DESDE,
  };
}
