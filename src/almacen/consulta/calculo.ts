/**
 * Almacén — el cálculo del inventario a un corte: saldo por artículo y
 * ubicación, lo que queda de cada entrada y su valor en pesos. Es el de
 * documentation/inventario_henry/calculo.js (el que generó la versión 2 del
 * reporte), con las correcciones del 2-dic para cortes anteriores al 9-nov;
 * las reglas, con su porqué, están en INVENTARIO_HENRY.md ("Reglas del
 * cálculo" y "Versión 2"). Funciones puras: las prueba consulta.spec.ts, y
 * documentation/inventario_henry/pruebas/comparar_api.ts compara corte por corte
 * contra calculo.js.
 */
import type { Ajuste, Base, Entrada, Salida } from './base';

export const CENTRAL = 'CENTRAL';
export const ZONA = 'ZONA_RECEPCION';
export const GRUPOS = [
  'CENTRAL',
  'Almacenes y contenedores',
  'Cajas de herramientas',
  'Zona de recepción',
] as const;

export function agrupa<T, K>(arr: T[], f: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const x of arr) {
    const k = f(x);
    const l = m.get(k);
    if (l) l.push(x);
    else m.set(k, [x]);
  }
  return m;
}
const suma = (m: Map<string, number>, k: string, q: number) =>
  m.set(k, (m.get(k) || 0) + q);
export const clave = (art: string, loc: string) => `${art}|${loc}`;
/** Seis decimales: quita el ruido de punto flotante. */
export const red = (x: number, d = 6) => Math.round(x * 10 ** d) / 10 ** d;
const AJUSTES_DE_SALDO = ['CURBALADJ', 'RECBALADJ', 'INSERTITEM'];

export interface TipoCambio {
  tc: number;
  fuente: string;
  vigente?: boolean;
}

/** Una recepción que cuenta como existencia, con a dónde llegó y cuánto queda disponible. */
export interface Recepcion {
  r: Entrada;
  id: number;
  art: string;
  fecha: string;
  captura: string;
  directa: boolean;
  recibido: number;
  /** Lo devuelto al proveedor o cancelado (en positivo). */
  devuelto: number;
  neto: number;
  moneda: string;
  costo: number;
  unidad: string;
  conversion: number;
  oc: string;
  /** Lo que al corte seguía en la zona de recepción. */
  enZona: number;
  destino: string;
  recibidoEnAlmacen: number;
  destinos: string[];
  /** Lo que pudo llegar a CENTRAL. */
  disponible: number;
  paraCentral: boolean;
  /** Salida directa: los ajustes positivos posteriores, con los que el material volvió a un almacén. */
  ajustes: Ajuste[];
  reingreso: number;
  tcDia: TipoCambio;
  tcOC: TipoCambio;
}

export type OrigenCapa =
  | 'entrada'
  | 'devolución'
  | 'entrada de salida directa'
  | 'entrada de otro almacén'
  | 'sin entrada';

export type ComoDevolucion =
  | 'recepción ligada'
  | 'mismo costo en dólares'
  | 'recepción más reciente del artículo'
  | 'costo en dólares de Maximo';

export interface BaseDevolucion {
  salida: Salida | undefined;
  base: Recepcion | null;
  como: ComoDevolucion;
}

export interface MotivoSinCosto {
  motivo: string;
  llego: string[];
  compras: boolean;
}

/** Lo que queda de una entrada en una ubicación (o lo que va sin costo). */
export interface Capa {
  origen: OrigenCapa;
  e?: Recepcion;
  /** La devolución al almacén con que se cubre (o que regresó en 0). */
  u?: Salida;
  /** Devolución: con qué recepción se valúa. */
  base?: Recepcion | null;
  salida?: Salida;
  como?: ComoDevolucion;
  cantidad: number;
  loc: string;
  art: string;
  saldo: number;
  enZona?: boolean;
  motivo?: string;
  llego?: string[];
  compras?: boolean;
}

export interface SaldoNegativo {
  art: string;
  loc: string;
  saldo: number;
}

export type Modelo = ReturnType<typeof crearModelo>;

/** Lo que guarda Maximo de una ubicación. */
interface Llegadas {
  altas: Ajuste[];
  ajustes: Ajuste[];
  traslados: Entrada[];
  activos: Entrada[];
}

export function crearModelo(base: Base, corte: string) {
  const { t } = base;
  const R = t.MATRECTRANS,
    U = t.MATUSETRANS,
    J = t.INVTRANS;
  const porRef = agrupa(
    R.filter((r) => r.RECEIPTREF),
    (r) => r.RECEIPTREF,
  );

  // --- Tipos de cambio del día (tabla EXCHANGE). Antes de 2024 solo hay días hábiles: se toma el último publicado.
  // Se descartan los renglones fuera de rango: el 1-ene-2021 se capturaron al revés (dólar a peso = 0.05041 y euro a peso = 1.2266).
  const RANGO: Record<string, [number, number]> = {
    'USD>MXN': [10, 30],
    'EUR>MXN': [10, 35],
    'MXN>USD': [1 / 30, 1 / 10],
    'EUR>USD': [0.5, 2],
    'CAD>USD': [0.5, 1.2],
  };
  const valido = (e: Base['t']['EXCHANGE'][number]) => {
    const r = RANGO[`${e.CURRENCYCODE}>${e.CURRENCYCODETO}`];
    return !r || (e.EXCHANGERATE >= r[0] && e.EXCHANGERATE <= r[1]);
  };
  const tcDescartados = t.EXCHANGE.filter((e) => !valido(e));
  const pares = agrupa(
    t.EXCHANGE.filter(valido),
    (e) => `${e.CURRENCYCODE}>${e.CURRENCYCODETO}`,
  );
  for (const l of pares.values())
    l.sort(
      (a, b) =>
        a.ACTIVEDATE.localeCompare(b.ACTIVEDATE) || a.EXCHANGEID - b.EXCHANGEID,
    );
  const ultimo = (par: string, f: string) => {
    const l = pares.get(par);
    if (!l) return null;
    let lo = 0,
      hi = l.length - 1,
      i = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (l[m].ACTIVEDATE <= f) {
        i = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    if (i < 0) return null;
    const e = l[i];
    return {
      tc: e.EXCHANGERATE,
      dia: e.ACTIVEDATE.slice(0, 10),
      vigente: f <= e.EXPIREDATE,
    };
  };
  // A pesos: directo (USD→MXN, EUR→MXN) o por dólares (EUR→USD × USD→MXN) o con el inverso (MXN→USD).
  const tcDia = (moneda: string, f: string): TipoCambio | null => {
    if (moneda === 'MXN') return { tc: 1, fuente: 'pesos' };
    const d = ultimo(`${moneda}>MXN`, f);
    if (d)
      return {
        tc: d.tc,
        fuente: `${moneda}→MXN del ${d.dia}`,
        vigente: d.vigente,
      };
    const inv = ultimo(`MXN>${moneda}`, f);
    if (inv)
      return {
        tc: 1 / inv.tc,
        fuente: `1 / MXN→${moneda} del ${inv.dia}`,
        vigente: inv.vigente,
      };
    const a = ultimo(`${moneda}>USD`, f),
      b = ultimo('USD>MXN', f);
    if (a && b)
      return {
        tc: a.tc * b.tc,
        fuente: `${moneda}→USD × USD→MXN del ${b.dia}`,
        vigente: a.vigente && b.vigente,
      };
    return null;
  };
  /** El del día, o un error que diga cuál falta (en la lectura del 18-nov no falta ninguno). */
  const tcDiaSeguro = (moneda: string, f: string): TipoCambio => {
    const d = tcDia(moneda, f);
    if (!d)
      throw new Error(
        `No hay tipo de cambio de ${moneda} a pesos para el ${f.slice(0, 10)}`,
      );
    return d;
  };

  // --- Tipo de cambio que guarda Maximo en la entrada (EXCHANGERATE2): el de la OC. En lo viejo no está: el de la OC, si lo tiene,
  // y si no, el del día de su fecha de cambio (EXCHANGEDATE), que da lo mismo en 582 de las 596 que sí lo traen.
  const ocs = agrupa(t.PO, (p) => p.PONUM);
  const tcOC = (r: Entrada): TipoCambio | null => {
    if (r.CURRENCYCODE === 'MXN') return { tc: 1, fuente: 'pesos' };
    if (r.EXCHANGERATE2 > 1)
      return {
        tc: r.EXCHANGERATE2,
        fuente: 'Maximo, en la entrada (el de la OC)',
      };
    const l = ocs.get(r.PONUM) || [];
    const p =
      l.find((x) => x.REVISIONNUM === r.POREVISIONNUM) ||
      l.sort((a, b) => b.REVISIONNUM - a.REVISIONNUM)[0];
    if (p && p.CURRENCYCODE === r.CURRENCYCODE && p.EXCHANGERATE2 > 1)
      return { tc: p.EXCHANGERATE2, fuente: `Maximo, en la OC ${r.PONUM}` };
    if (p && p.EXCHANGEDATE) {
      const d = tcDia(
        r.CURRENCYCODE,
        p.EXCHANGEDATE.slice(0, 10) + 'T23:59:59',
      );
      if (d)
        return {
          tc: d.tc,
          fuente: `del día de la fecha de cambio de la OC (${p.EXCHANGEDATE.slice(0, 10)})`,
        };
    }
    const d = tcDia(r.CURRENCYCODE, r.ACTUALDATE);
    return d ? { tc: d.tc, fuente: 'sin OC: el del día de la entrada' } : null;
  };

  // --- Saldo al corte por artículo y almacén: el de hoy menos lo que pasó después del corte.
  // Recepciones, devoluciones y salidas cuentan por su fecha real (ACTUALDATE); las transferencias, por la de captura, porque su
  // fecha real es la de la recepción; los ajustes solo tienen la de captura.
  // Para cortes anteriores (2-dic; en el del 9-nov no cambian nada) no cuentan:
  //   - los movimientos sin almacén: las salidas y devoluciones de las recepciones de salida directa no tocan ningún saldo;
  //   - los traslados por pieza de un activo rotativo que sale de la zona de recepción (sin almacén de origen y ligados a la
  //     recepción): repiten el traslado desde la zona (29103 y 29104 del 2701418 junto al 29105);
  //   - la cancelación o devolución al proveedor de lo que seguía en la zona, aunque Maximo le ponga otro almacén (la 26607 del
  //     2701378 dice CENTRAL). Se decide por cantidad: si a la fecha en que se capturó seguía en la zona lo que devuelve (lo recibido
  //     menos lo que ya había salido de la zona y lo ya devuelto), salió de la zona; si no, del almacén que dice Maximo;
  //   - la zona de recepción: Maximo no le lleva saldo (es de tipo HOLDING). Lo que hay ahí al corte sale de las recepciones
  //     (enZona, abajo); si entrara también aquí, se contaría dos veces.
  // Los saldos negativos que quedan son de Maximo (una salida con fecha real anterior a la llegada del material, capturada después):
  // no entran en el reporte y se avisan (negativos).
  const fechaEntrada = (r: Entrada) =>
    r.ISSUETYPE === 'TRANSFER' ? r.TRANSDATE : r.ACTUALDATE || r.TRANSDATE;
  const fechaSalida = (r: Salida) => r.ACTUALDATE || r.TRANSDATE;
  const recepcionCruda = new Map(R.map((r) => [r.MATRECTRANSID, r]));
  const porPieza = (r: Entrada) =>
    r.ISSUETYPE === 'TRANSFER' &&
    !r.FROMSTORELOC &&
    !!r.RECEIPTREF &&
    (porRef.get(r.RECEIPTREF) || []).some(
      (x) =>
        x !== r &&
        x.ISSUETYPE === 'TRANSFER' &&
        x.FROMSTORELOC === ZONA &&
        x.TOSTORELOC === r.TOSTORELOC,
    );
  // Lo que saca de la zona lo recibido: el traslado desde la zona, o uno sin almacén de origen que no repite otro (porPieza). La
  // misma regla vale para el saldo y para lo que sigue en la zona (enZona), para no contar dos veces.
  const sacaDeLaZona = (x: Entrada) =>
    x.ISSUETYPE === 'TRANSFER' &&
    (x.FROMSTORELOC === ZONA || (!x.FROMSTORELOC && !porPieza(x)));
  const esDevolucion = (x: Entrada) =>
    ['RETURN', 'VOIDRECEIPT'].includes(x.ISSUETYPE);
  const salioDeLaZona = (r: Entrada) => {
    const rec = recepcionCruda.get(r.RECEIPTREF);
    if (!esDevolucion(r) || rec?.TOSTORELOC !== ZONA) return false;
    const ligadas = porRef.get(r.RECEIPTREF) || [];
    const sacado = ligadas
      .filter((x) => sacaDeLaZona(x) && x.TRANSDATE <= r.TRANSDATE)
      .reduce((s, x) => s + x.QUANTITY, 0);
    const devueltoAntes = ligadas
      .filter(
        (x) =>
          x !== r &&
          esDevolucion(x) &&
          (x.TRANSDATE < r.TRANSDATE ||
            (x.TRANSDATE === r.TRANSDATE && x.MATRECTRANSID < r.MATRECTRANSID)),
      )
      .reduce((s, x) => s - x.QUANTITY, 0);
    return -r.QUANTITY <= rec.QUANTITY - sacado - devueltoAntes + 1e-9;
  };
  const almacenReal = (loc: string) => !!loc && loc !== ZONA;
  const hoy = new Map<string, number>(),
    despues = new Map<string, number>();
  for (const b of t.INVBALANCES)
    suma(hoy, clave(b.ITEMNUM, b.LOCATION), b.CURBAL);
  for (const r of R) {
    if (fechaEntrada(r) <= corte || porPieza(r) || salioDeLaZona(r)) continue;
    if (almacenReal(r.TOSTORELOC))
      suma(despues, clave(r.ITEMNUM, r.TOSTORELOC), r.QUANTITY);
    if (almacenReal(r.FROMSTORELOC))
      suma(despues, clave(r.ITEMNUM, r.FROMSTORELOC), -r.QUANTITY);
  }
  for (const r of U) {
    if (fechaSalida(r) <= corte || !almacenReal(r.STORELOC)) continue;
    suma(despues, clave(r.ITEMNUM, r.STORELOC), r.QUANTITY);
  }
  for (const r of J) {
    if (r.TRANSDATE <= corte || !almacenReal(r.STORELOC)) continue;
    if (AJUSTES_DE_SALDO.includes(r.TRANSTYPE))
      suma(despues, clave(r.ITEMNUM, r.STORELOC), r.QUANTITY);
  }
  const saldo = new Map<string, number>();
  const negativos: SaldoNegativo[] = [];
  for (const k of new Set([...hoy.keys(), ...despues.keys()])) {
    const q = red((hoy.get(k) || 0) - (despues.get(k) || 0));
    if (q === 0) continue;
    saldo.set(k, q);
    if (q < 0) {
      const [art, loc] = k.split('|');
      negativos.push({ art, loc, saldo: q });
    }
  }
  negativos.sort(
    (a, b) => a.loc.localeCompare(b.loc) || a.art.localeCompare(b.art),
  );

  // --- Recepciones que cuentan como existencia.
  // Fuera: las de salida directa (ISSUE), que se entregaron a una orden de trabajo sin pasar por un almacén.
  // Se les restan las devoluciones al proveedor y las cancelaciones (RETURN y VOIDRECEIPT, ligadas por RECEIPTREF).
  // Si entraron a la zona de recepción, solo cuenta lo que pasó a un almacén antes del corte.
  // A qué almacén llegaron: el destino, o el de la transferencia que la sacó de la zona de recepción.
  // Llega a CENTRAL si de ese almacén salió después una cadena de transferencias del artículo que termina en CENTRAL (por ejemplo,
  // CONT-1 → CONT-ROJO → CENTRAL, como en la consolidación del 18-sep-2024).
  // De lo recibido, solo puede haber llegado lo que pasó por toda la cadena: en cada tramo, lo que se trasladó después de la fecha de llegada.
  const traslados = agrupa(
    R.filter(
      (r) =>
        r.ISSUETYPE === 'TRANSFER' &&
        r.FROMSTORELOC &&
        r.FROMSTORELOC !== ZONA &&
        r.TOSTORELOC &&
        r.TOSTORELOC !== r.FROMSTORELOC &&
        fechaEntrada(r) <= corte,
    ),
    (r) => r.ITEMNUM,
  );
  // Lo mismo hacia cualquier ubicación (versión 2): CENTRAL usa capacidadA(CENTRAL, …).
  const capacidadA = (
    dest: string,
    art: string,
    desde: string,
    f: string,
    q: number,
  ) => {
    let mejor = 0;
    const camino = new Set<string>();
    const paso = (loc: string, fl: string, cap: number) => {
      if (loc === dest) {
        mejor = Math.max(mejor, cap);
        return;
      }
      if (camino.has(loc) || camino.size > 8) return;
      camino.add(loc);
      const tramos = new Map<string, { q: number; f: string }>();
      for (const tr of traslados.get(art) || []) {
        const ft = fechaEntrada(tr);
        if (tr.FROMSTORELOC !== loc || ft < fl) continue;
        const d = tramos.get(tr.TOSTORELOC) || { q: 0, f: ft };
        d.q += tr.QUANTITY;
        if (ft < d.f) d.f = ft;
        tramos.set(tr.TOSTORELOC, d);
      }
      for (const [siguiente, d] of tramos)
        paso(siguiente, d.f, Math.min(cap, d.q));
      camino.delete(loc);
    };
    paso(desde, f, q);
    return red(mejor);
  };
  const capacidadACentral = (
    art: string,
    desde: string,
    f: string,
    q: number,
  ) => capacidadA(CENTRAL, art, desde, f, q);
  // Lo que volvió a un almacén con un ajuste (alta o ajuste de saldo positivo), para las recepciones de salida directa.
  const ajustesPositivos = agrupa(
    J.filter(
      (j) =>
        AJUSTES_DE_SALDO.includes(j.TRANSTYPE) &&
        j.QUANTITY > 0 &&
        j.TRANSDATE <= corte,
    ).sort((a, b) => a.TRANSDATE.localeCompare(b.TRANSDATE)),
    (j) => j.ITEMNUM,
  );
  const recepciones: Recepcion[] = [];
  for (const r of R) {
    if (r.ISSUETYPE !== 'RECEIPT' || r.QUANTITY <= 0 || r.ACTUALDATE > corte)
      continue;
    const ligadas = porRef.get(r.MATRECTRANSID) || [];
    const devuelto = ligadas
      .filter(
        (x) =>
          ['RETURN', 'VOIDRECEIPT'].includes(x.ISSUETYPE) &&
          fechaEntrada(x) <= corte,
      )
      .reduce((s, x) => s - x.QUANTITY, 0);
    const directa = r.ISSUE === true;
    const neto = red(r.QUANTITY - devuelto);
    let destino = r.TOSTORELOC || '';
    let enZona = 0;
    if (destino === ZONA && !directa) {
      // Los traslados que la sacan de la zona (sacaDeLaZona): los de cada pieza de un activo repiten el traslado desde la zona.
      const tr = ligadas.filter((x) => sacaDeLaZona(x) && x.TRANSDATE <= corte);
      const pasado = tr.reduce((s, x) => s + x.QUANTITY, 0);
      enZona = red(Math.max(0, neto - pasado));
      destino =
        [...new Set(tr.map((x) => x.TOSTORELOC || '-'))].join('+') || ZONA;
    }
    const recibidoEnAlmacen = red(neto - enZona);
    const destinos = [...new Set(destino.split('+'))];
    const fecha = r.ACTUALDATE;
    const disponible = directa
      ? 0
      : destinos.includes(CENTRAL)
        ? recibidoEnAlmacen
        : Math.max(
            0,
            ...destinos.map((d) =>
              capacidadACentral(r.ITEMNUM, d, fecha, recibidoEnAlmacen),
            ),
          );
    // Salida directa: el material pudo volver a un almacén solo con un ajuste posterior, y solo por lo que entró con ese ajuste.
    const ajustes = directa
      ? (ajustesPositivos.get(r.ITEMNUM) || []).filter(
          (j) => j.TRANSDATE >= fecha,
        )
      : [];
    const tc = tcOC(r);
    if (!tc)
      throw new Error(
        `No hay tipo de cambio de ${r.CURRENCYCODE} a pesos para la entrada ${r.MATRECTRANSID}`,
      );
    recepciones.push({
      r,
      id: r.MATRECTRANSID,
      art: r.ITEMNUM,
      fecha,
      captura: r.TRANSDATE,
      directa,
      recibido: r.QUANTITY,
      devuelto,
      neto,
      moneda: r.CURRENCYCODE,
      costo: r.CURRENCYUNITCOST,
      unidad: r.RECEIVEDUNIT,
      conversion: r.CONVERSION || 1,
      oc: r.PONUM ? `${r.PONUM}${r.POLINENUM ? `/${r.POLINENUM}` : ''}` : '',
      enZona,
      destino,
      recibidoEnAlmacen,
      destinos,
      disponible,
      paraCentral: disponible > 0,
      ajustes,
      reingreso: directa
        ? Math.min(neto, red(ajustes.reduce((s, j) => s + j.QUANTITY, 0)))
        : 0,
      tcDia: tcDiaSeguro(r.CURRENCYCODE, fecha),
      tcOC: tc,
    });
  }
  const recPorArt = agrupa(recepciones, (e) => e.art);
  for (const l of recPorArt.values())
    l.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);

  // Devoluciones al almacén (salidas que regresan), por si las recepciones no alcanzan a cubrir el saldo.
  const salidas = new Map(U.map((u) => [u.MATUSETRANSID, u]));
  const porFechaDesc = (a: Salida, b: Salida) =>
    b.ACTUALDATE.localeCompare(a.ACTUALDATE) ||
    b.MATUSETRANSID - a.MATUSETRANSID;
  const devoluciones = agrupa(
    U.filter(
      (u) =>
        u.ISSUETYPE === 'RETURN' &&
        u.STORELOC === CENTRAL &&
        u.ACTUALDATE <= corte &&
        u.QUANTITY > 0,
    ).sort(porFechaDesc),
    (u) => u.ITEMNUM,
  );

  // --- Lo que queda de cada entrada al corte. El saldo de CENTRAL se cubre, en este orden:
  //   1. con las recepciones que llegaron a CENTRAL, de la más reciente a la más antigua (la lógica de su reporte FIFO);
  //   2. con las devoluciones al almacén (salidas que regresaron a CENTRAL), valuadas con la recepción de la que salieron (ligada en la
  //      devolución o en su salida), o con la recepción del artículo del mismo costo en dólares, o con la más reciente del artículo;
  //      si el artículo no tiene recepciones, con su costo en dólares, y si es 0, queda "sin entrada con costo";
  //   3. con las demás recepciones del artículo, de la más reciente a la más antigua: primero las de salida directa cuyo material volvió
  //      a un almacén con un ajuste posterior (como el 2003296 y el 2004230), hasta lo que entró con ese ajuste, y al final las que
  //      llegaron a otro almacén, por lo que les quede. Su reporte FIFO las toma todas, sin ese orden;
  //   4. lo que aún falte queda "sin entrada con costo" (por ejemplo, saldos iniciales de 2019 y 2020).
  const recepcionPorId = new Map(recepciones.map((e) => [e.id, e]));
  // Con qué recepción se valúa una devolución al almacén: la ligada (en la devolución o en su salida), la del mismo costo en dólares o
  // la más reciente del artículo. Sin ninguna y con costo 0 en Maximo, null ("sin entrada con costo").
  const baseDevolucion = (
    u: Salida,
    lista: Recepcion[],
  ): BaseDevolucion | null => {
    const salida = salidas.get(u.ISSUEID);
    const ligada =
      recepcionPorId.get(u.MATRECTRANSID) ||
      (salida && recepcionPorId.get(salida.MATRECTRANSID)) ||
      null;
    const mismoCosto = lista.find(
      (e) =>
        e.fecha <= u.ACTUALDATE &&
        u.UNITCOST > 0 &&
        Math.abs(e.r.UNITCOST - u.UNITCOST) < 0.005,
    );
    const reciente =
      lista.find((e) => e.fecha <= u.ACTUALDATE) || lista[0] || null;
    const base = ligada || mismoCosto || reciente;
    if (!base && !(u.UNITCOST > 0)) return null;
    return {
      salida,
      base,
      como: ligada
        ? 'recepción ligada'
        : mismoCosto
          ? 'mismo costo en dólares'
          : reciente
            ? 'recepción más reciente del artículo'
            : 'costo en dólares de Maximo',
    };
  };
  type CapaSinLugar = Omit<Capa, 'loc' | 'art' | 'saldo'>;
  const cubrirCentral = (art: string, cantidad: number): CapaSinLugar[] => {
    const capas: CapaSinLugar[] = [];
    const usado = new Map<number, number>();
    let resta = cantidad;
    const toma = (e: Recepcion, origen: OrigenCapa, tope: number) => {
      const libre = red(tope - (usado.get(e.id) || 0));
      if (libre <= 0 || resta <= 1e-9) return;
      const q = Math.min(libre, resta);
      resta = red(resta - q);
      usado.set(e.id, (usado.get(e.id) || 0) + q);
      capas.push({ origen, e, cantidad: q });
    };
    const lista = recPorArt.get(art) || [];
    for (const e of lista) if (e.paraCentral) toma(e, 'entrada', e.disponible);
    for (const u of devoluciones.get(art) || []) {
      if (resta <= 1e-9) break;
      const q = Math.min(u.QUANTITY, resta);
      resta = red(resta - q);
      const d = baseDevolucion(u, lista);
      if (!d) {
        capas.push({ origen: 'sin entrada', u, cantidad: q });
        continue;
      }
      capas.push({ origen: 'devolución', u, ...d, cantidad: q });
    }
    for (const e of lista)
      if (e.directa && e.reingreso > 0)
        toma(e, 'entrada de salida directa', e.reingreso);
    for (const e of lista)
      if (!e.directa)
        toma(e, 'entrada de otro almacén', red(e.neto - e.enZona));
    if (resta > 1e-9) capas.push({ origen: 'sin entrada', cantidad: resta });
    return capas;
  };

  // --- Versión 2: todas las ubicaciones con saldo al corte, más lo que quedó en la zona de recepción.
  // CENTRAL va primero (queda igual que en la versión 1). Después, las cajas de herramientas (destino de los traslados) y al final
  // los almacenes y contenedores. Cada ubicación se cubre con las mismas reglas, en este orden:
  //   1. las recepciones que llegaron a ella (directo, desde la zona de recepción o por una cadena de traslados);
  //   2. las devoluciones a esa ubicación, valuadas como en CENTRAL;
  //   3. las de salida directa cuyo material volvió con un ajuste y, al final, las del artículo que llegaron a otra ubicación;
  //   4. lo que falte va sin costo, con su motivo.
  // Una recepción nunca se usa dos veces: lo que toma una ubicación ya no lo puede tomar otra.
  const ubicaciones = new Map(t.LOCATIONS.map((l) => [l.LOCATION, l]));
  const tipoDe = (loc: string) => ubicaciones.get(loc)?.TYPE || '';
  const grupoDe = (loc: string): (typeof GRUPOS)[number] =>
    loc === CENTRAL
      ? 'CENTRAL'
      : loc === ZONA
        ? 'Zona de recepción'
        : tipoDe(loc) === 'LABOR'
          ? 'Cajas de herramientas'
          : 'Almacenes y contenedores';
  const devolucionesEn = agrupa(
    U.filter(
      (u) =>
        u.ISSUETYPE === 'RETURN' &&
        u.STORELOC &&
        u.ACTUALDATE <= corte &&
        u.QUANTITY > 0,
    ).sort(porFechaDesc),
    (u) => clave(u.ITEMNUM, u.STORELOC),
  );
  // Cómo llegó el saldo a cada ubicación (para explicar lo que va sin costo): altas con saldo, ajustes de conteo positivos, traslados
  // desde otro almacén y movimientos de activos rotativos (TRANSFER sin almacén de origen, sin contar los traslados por pieza).
  const llegadas = new Map<string, Llegadas>();
  const llegada = (k: string) => {
    let l = llegadas.get(k);
    if (!l) {
      l = { altas: [], ajustes: [], traslados: [], activos: [] };
      llegadas.set(k, l);
    }
    return l;
  };
  for (const j of J)
    if (j.TRANSDATE <= corte && j.QUANTITY > 0) {
      if (j.TRANSTYPE === 'INSERTITEM')
        llegada(clave(j.ITEMNUM, j.STORELOC)).altas.push(j);
      else if (['CURBALADJ', 'RECBALADJ'].includes(j.TRANSTYPE))
        llegada(clave(j.ITEMNUM, j.STORELOC)).ajustes.push(j);
    }
  for (const r of R) {
    if (r.ISSUETYPE !== 'TRANSFER' || !r.TOSTORELOC || fechaEntrada(r) > corte)
      continue;
    if (
      r.FROMSTORELOC &&
      r.FROMSTORELOC !== r.TOSTORELOC &&
      r.FROMSTORELOC !== ZONA
    )
      llegada(clave(r.ITEMNUM, r.TOSTORELOC)).traslados.push(r);
    else if (!r.FROMSTORELOC && r.QUANTITY > 0 && !porPieza(r))
      llegada(clave(r.ITEMNUM, r.TOSTORELOC)).activos.push(r);
  }
  // Por qué algo va sin costo:
  //   "Devolución en 0": regresó al almacén con costo 0 y el artículo no tiene recepciones;
  //   "Sus compras no alcanzan": tiene recepciones que entraron a un almacén, pero ya cubren su saldo en este u otros;
  //   "Solo compras de salida directa": sus únicas recepciones se entregaron a una orden de trabajo sin pasar por un almacén;
  //   "Sin compras en Maximo": no tiene recepciones.
  const motivoSinCosto = (
    art: string,
    loc: string,
    u: Salida | null | undefined,
  ): MotivoSinCosto => {
    const l = llegadas.get(clave(art, loc)) || {
      altas: [],
      ajustes: [],
      traslados: [],
      activos: [],
    };
    const recs = recPorArt.get(art) || [];
    const deAlmacen = recs.some((e) => !e.directa && e.recibidoEnAlmacen > 0);
    const directas = recs.some((e) => e.directa && e.neto > 0);
    const dia = (f: string) => f.slice(0, 10);
    const como: string[] = [];
    if (l.altas.length)
      como.push(
        `con alta del artículo con saldo (${dia(l.altas.map((j) => j.TRANSDATE).sort()[0])})`,
      );
    if (l.ajustes.length)
      como.push(
        `con ${l.ajustes.length === 1 ? 'un ajuste' : `${l.ajustes.length} ajustes`} de conteo`,
      );
    if (l.traslados.length)
      como.push(
        `por traslado desde ${[...new Set(l.traslados.map((r) => r.FROMSTORELOC))].slice(0, 3).join(', ')}`,
      );
    if (l.activos.length)
      como.push(
        `por movimiento de un activo rotativo (${dia(l.activos.map((r) => r.TRANSDATE).sort()[0])})`,
      );
    const motivo = u
      ? 'Devolución en 0'
      : deAlmacen
        ? 'Sus compras no alcanzan'
        : directas
          ? 'Solo compras de salida directa'
          : 'Sin compras en Maximo';
    return { motivo, llego: como, compras: recs.length > 0 };
  };
  const cubrirTodo = () => {
    const usado = new Map<number, number>();
    const capas: Capa[] = [];
    const pares = [...saldo]
      .filter(([, q]) => q > 0)
      .map(([k, q]) => {
        const [art, loc] = k.split('|');
        return { art, loc, q };
      });
    for (const p of pares
      .filter((x) => x.loc === CENTRAL)
      .sort((a, b) => a.art.localeCompare(b.art))) {
      for (const c of cubrirCentral(p.art, p.q)) {
        if (c.e) usado.set(c.e.id, red((usado.get(c.e.id) || 0) + c.cantidad));
        capas.push({
          ...c,
          loc: CENTRAL,
          art: p.art,
          saldo: p.q,
          ...(c.origen === 'sin entrada'
            ? motivoSinCosto(p.art, CENTRAL, c.u)
            : {}),
        });
      }
    }
    const resto = pares
      .filter((x) => x.loc !== CENTRAL)
      .sort(
        (a, b) =>
          (tipoDe(a.loc) === 'LABOR' ? 0 : 1) -
            (tipoDe(b.loc) === 'LABOR' ? 0 : 1) ||
          a.loc.localeCompare(b.loc) ||
          a.art.localeCompare(b.art),
      );
    for (const p of resto) {
      let resta = p.q;
      const lista = recPorArt.get(p.art) || [];
      const lugar = { loc: p.loc, art: p.art, saldo: p.q };
      const toma = (e: Recepcion, origen: OrigenCapa, tope: number) => {
        const libre = e.directa
          ? red(tope - (usado.get(e.id) || 0))
          : Math.min(
              red(tope),
              red(e.recibidoEnAlmacen - (usado.get(e.id) || 0)),
            );
        if (libre <= 1e-9 || resta <= 1e-9) return;
        const q = Math.min(libre, resta);
        resta = red(resta - q);
        usado.set(e.id, red((usado.get(e.id) || 0) + q));
        capas.push({ origen, e, cantidad: q, ...lugar });
      };
      for (const e of lista) {
        if (e.directa || resta <= 1e-9) continue;
        const cap = e.destinos.includes(p.loc)
          ? e.recibidoEnAlmacen
          : Math.max(
              0,
              ...e.destinos.map((d) =>
                capacidadA(p.loc, p.art, d, e.fecha, e.recibidoEnAlmacen),
              ),
            );
        if (cap > 0) toma(e, 'entrada', cap);
      }
      for (const u of devolucionesEn.get(clave(p.art, p.loc)) || []) {
        if (resta <= 1e-9) break;
        const q = Math.min(u.QUANTITY, resta);
        resta = red(resta - q);
        const d = baseDevolucion(u, lista);
        capas.push(
          d
            ? { origen: 'devolución', u, ...d, cantidad: q, ...lugar }
            : {
                origen: 'sin entrada',
                u,
                cantidad: q,
                ...lugar,
                ...motivoSinCosto(p.art, p.loc, u),
              },
        );
      }
      for (const e of lista)
        if (e.directa && e.reingreso > 0)
          toma(e, 'entrada de salida directa', e.reingreso);
      for (const e of lista)
        if (!e.directa) toma(e, 'entrada de otro almacén', e.recibidoEnAlmacen);
      if (resta > 1e-9)
        capas.push({
          origen: 'sin entrada',
          cantidad: resta,
          ...lugar,
          ...motivoSinCosto(p.art, p.loc, null),
        });
    }
    // Lo que se recibió antes del corte y seguía en la zona de recepción, sin pasar a un almacén: queda con su propia recepción.
    const zona = recepciones.filter((e) => e.enZona > 0);
    const saldoZona = new Map<string, number>();
    for (const e of zona)
      saldoZona.set(e.art, red((saldoZona.get(e.art) || 0) + e.enZona));
    for (const e of zona)
      capas.push({
        origen: 'entrada',
        e,
        cantidad: e.enZona,
        loc: ZONA,
        art: e.art,
        saldo: saldoZona.get(e.art)!,
        enZona: true,
      });
    return { capas, usado, saldoZona };
  };

  return {
    corte,
    saldo,
    negativos,
    porRef,
    sacaDeLaZona,
    recepciones,
    recPorArt,
    baseDevolucion,
    cubrirTodo,
    ubicaciones,
    tipoDe,
    grupoDe,
    tcDia: tcDiaSeguro,
    tcDescartados,
  };
}
