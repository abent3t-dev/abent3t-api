/**
 * Almacén — la base para consultar el inventario a cualquier fecha y hora
 * (pedido de Mariana del 2-dic; documentation/ALMACEN.md, "Consultas a
 * cualquier fecha y hora").
 *
 * Es una lectura de Maximo que se baja una vez de A (la del 18-nov), con solo
 * los campos que usa el cálculo, más su INVENTARIO AL CORTE del 9-nov para la
 * descripción, el almacén físico y la clasificación de CENTRAL. La arma
 * documentation/inventario_henry/exportar_base.js y la carga
 * `npm run almacen:cargar-base`. Lo que hay después de esa lectura no se puede
 * consultar: para eso hace falta otra descarga.
 *
 * Las tablas van por columnas ({campos, filas}) y ya normalizadas: textos sin
 * valor = '', números sin valor = 0 y fechas 'AAAA-MM-DDTHH:MM:SS' (hora de
 * México, como Maximo) o ''. Funciones puras: las prueba consulta.spec.ts.
 */
import { gunzipSync } from 'zlib';

export const FORMATO_BASE = 'almacen-base/1';

/** MATRECTRANS: recepciones, traslados, devoluciones al proveedor, cancelaciones y facturas. */
export interface Entrada {
  MATRECTRANSID: number;
  ITEMNUM: string;
  ISSUETYPE: string;
  QUANTITY: number;
  FROMSTORELOC: string;
  TOSTORELOC: string;
  ACTUALDATE: string;
  TRANSDATE: string;
  RECEIPTREF: number;
  /** Recepción de salida directa: se entregó a una orden de trabajo sin pasar por un almacén. */
  ISSUE: boolean;
  CURRENCYCODE: string;
  CURRENCYUNITCOST: number;
  UNITCOST: number;
  EXCHANGERATE2: number;
  RECEIVEDUNIT: string;
  CONVERSION: number;
  PONUM: string;
  POLINENUM: number;
  POREVISIONNUM: number;
  REFWO: string;
  DESCRIPTION: string;
  /** La salida ligada (9 de 13,446): desempata el orden de las descripciones, como en catalogos.js. */
  MATUSETRANSID: number;
}

/** MATUSETRANS: salidas y devoluciones al almacén. */
export interface Salida {
  MATUSETRANSID: number;
  ITEMNUM: string;
  ISSUETYPE: string;
  QUANTITY: number;
  STORELOC: string;
  ACTUALDATE: string;
  TRANSDATE: string;
  ISSUEID: number;
  MATRECTRANSID: number;
  UNITCOST: number;
  EXCHANGERATE2: number;
  REFWO: string;
  WONUM: string;
  INVUSEID: number;
  INVUSELINEID: number;
  BINNUM: string;
  MEMO: string;
  DESCRIPTION: string;
}

/** INVTRANS: altas, ajustes de conteo y de costo. */
export interface Ajuste {
  ITEMNUM: string;
  TRANSTYPE: string;
  QUANTITY: number;
  STORELOC: string;
  TRANSDATE: string;
}

/** INVBALANCES: el saldo de hoy (el de la lectura). */
export interface SaldoMaximo {
  ITEMNUM: string;
  LOCATION: string;
  CURBAL: number;
}

/** INVENTORY: el artículo en una ubicación. */
export interface Inventario {
  ITEMNUM: string;
  LOCATION: string;
  ISSUEUNIT: string;
  PHYSSTORELOC: string;
}

/** EXCHANGE: tipos de cambio por día. */
export interface TipoCambioMaximo {
  EXCHANGEID: number;
  CURRENCYCODE: string;
  CURRENCYCODETO: string;
  EXCHANGERATE: number;
  ACTIVEDATE: string;
  EXPIREDATE: string;
}

export interface Articulo {
  ITEMNUM: string;
  DESCRIPTION: string;
  ISSUEUNIT: string;
  ITEMTYPE: string;
  CLASSSTRUCTUREID: string;
}

export interface OrdenCompra {
  PONUM: string;
  REVISIONNUM: number;
  CURRENCYCODE: string;
  EXCHANGERATE2: number;
  EXCHANGEDATE: string;
}

export interface UbicacionMaximo {
  LOCATION: string;
  DESCRIPTION: string;
  TYPE: string;
}

/** Una fila de su INVENTARIO AL CORTE del 9-nov (solo CENTRAL). */
export interface SuInventario {
  parte: string;
  descripcion: string;
  fisico: string;
  clasificacion: string;
}

/** La descarga de apoyo (opcional): clasificación de Maximo y documentos de uso de las devoluciones. */
export interface Clase {
  CLASSSTRUCTUREID: string;
  CLASSIFICATIONID: string;
  PARENT: string;
}
export interface DocumentoUso {
  INVUSEID: number;
  INVUSENUM: string;
  DESCRIPTION: string;
}
export interface LineaDocumentoUso {
  INVUSELINEID: number;
  REMARK: string;
}

export interface Tablas {
  MATRECTRANS: Entrada[];
  MATUSETRANS: Salida[];
  INVTRANS: Ajuste[];
  INVBALANCES: SaldoMaximo[];
  INVENTORY: Inventario[];
  EXCHANGE: TipoCambioMaximo[];
  ITEM: Articulo[];
  PO: OrdenCompra[];
  LOCATIONS: UbicacionMaximo[];
}

export interface Apoyo {
  inicio: string;
  CLASSSTRUCTURE: Clase[];
  INVUSE: DocumentoUso[];
  INVUSELINE: LineaDocumentoUso[];
}

export interface Base {
  formato: string;
  /** La lectura de Maximo: el archivo, su sha256 y cuándo se leyó (hora de México). */
  fuente: { archivo: string; sha256: string; inicio: string; fin: string };
  /** El primer y el último corte que se pueden consultar ('AAAA-MM-DDTHH:MM:SS'). */
  consulta: { desde: string; hasta: string };
  t: Tablas;
  inventario: SuInventario[];
  apoyo: Apoyo | null;
}

type Tipo = 'texto' | 'numero' | 'fecha' | 'bool';

/** Los campos de cada tabla y su tipo: lo que trae la base y lo que usa el cálculo. */
export const ESQUEMA: Record<keyof Tablas, Record<string, Tipo>> = {
  MATRECTRANS: {
    MATRECTRANSID: 'numero',
    ITEMNUM: 'texto',
    ISSUETYPE: 'texto',
    QUANTITY: 'numero',
    FROMSTORELOC: 'texto',
    TOSTORELOC: 'texto',
    ACTUALDATE: 'fecha',
    TRANSDATE: 'fecha',
    RECEIPTREF: 'numero',
    ISSUE: 'bool',
    CURRENCYCODE: 'texto',
    CURRENCYUNITCOST: 'numero',
    UNITCOST: 'numero',
    EXCHANGERATE2: 'numero',
    RECEIVEDUNIT: 'texto',
    CONVERSION: 'numero',
    PONUM: 'texto',
    POLINENUM: 'numero',
    POREVISIONNUM: 'numero',
    REFWO: 'texto',
    DESCRIPTION: 'texto',
    MATUSETRANSID: 'numero',
  },
  MATUSETRANS: {
    MATUSETRANSID: 'numero',
    ITEMNUM: 'texto',
    ISSUETYPE: 'texto',
    QUANTITY: 'numero',
    STORELOC: 'texto',
    ACTUALDATE: 'fecha',
    TRANSDATE: 'fecha',
    ISSUEID: 'numero',
    MATRECTRANSID: 'numero',
    UNITCOST: 'numero',
    EXCHANGERATE2: 'numero',
    REFWO: 'texto',
    WONUM: 'texto',
    INVUSEID: 'numero',
    INVUSELINEID: 'numero',
    BINNUM: 'texto',
    MEMO: 'texto',
    DESCRIPTION: 'texto',
  },
  INVTRANS: {
    ITEMNUM: 'texto',
    TRANSTYPE: 'texto',
    QUANTITY: 'numero',
    STORELOC: 'texto',
    TRANSDATE: 'fecha',
  },
  INVBALANCES: { ITEMNUM: 'texto', LOCATION: 'texto', CURBAL: 'numero' },
  INVENTORY: {
    ITEMNUM: 'texto',
    LOCATION: 'texto',
    ISSUEUNIT: 'texto',
    PHYSSTORELOC: 'texto',
  },
  EXCHANGE: {
    EXCHANGEID: 'numero',
    CURRENCYCODE: 'texto',
    CURRENCYCODETO: 'texto',
    EXCHANGERATE: 'numero',
    ACTIVEDATE: 'fecha',
    EXPIREDATE: 'fecha',
  },
  ITEM: {
    ITEMNUM: 'texto',
    DESCRIPTION: 'texto',
    ISSUEUNIT: 'texto',
    ITEMTYPE: 'texto',
    CLASSSTRUCTUREID: 'texto',
  },
  PO: {
    PONUM: 'texto',
    REVISIONNUM: 'numero',
    CURRENCYCODE: 'texto',
    EXCHANGERATE2: 'numero',
    EXCHANGEDATE: 'fecha',
  },
  LOCATIONS: { LOCATION: 'texto', DESCRIPTION: 'texto', TYPE: 'texto' },
};

const ESQUEMA_INVENTARIO: Record<keyof SuInventario, Tipo> = {
  parte: 'texto',
  descripcion: 'texto',
  fisico: 'texto',
  clasificacion: 'texto',
};
const ESQUEMA_APOYO = {
  CLASSSTRUCTURE: {
    CLASSSTRUCTUREID: 'texto',
    CLASSIFICATIONID: 'texto',
    PARENT: 'texto',
  },
  INVUSE: { INVUSEID: 'numero', INVUSENUM: 'texto', DESCRIPTION: 'texto' },
  INVUSELINE: { INVUSELINEID: 'numero', REMARK: 'texto' },
} satisfies Record<string, Record<string, Tipo>>;

/** Las tablas sin las que no hay cálculo (deben traer filas). */
const INDISPENSABLES: (keyof Tablas)[] = [
  'MATRECTRANS',
  'MATUSETRANS',
  'INVTRANS',
  'INVBALANCES',
  'INVENTORY',
  'EXCHANGE',
  'ITEM',
  'LOCATIONS',
];

export const FECHA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

interface TablaCruda {
  campos?: unknown;
  filas?: unknown;
}

const esTipo = (v: unknown, tipo: Tipo): boolean =>
  tipo === 'texto'
    ? typeof v === 'string'
    : tipo === 'numero'
      ? typeof v === 'number' && Number.isFinite(v)
      : tipo === 'bool'
        ? typeof v === 'boolean'
        : typeof v === 'string' && (v === '' || FECHA.test(v));

/**
 * Una tabla por columnas → objetos, revisando que traiga los campos del
 * esquema con su tipo. Los problemas se juntan (hasta 5 por tabla).
 */
function leerTabla<T>(
  nombre: string,
  cruda: TablaCruda | undefined,
  esquema: Record<string, Tipo>,
  problemas: string[],
): T[] {
  if (!cruda || !Array.isArray(cruda.campos) || !Array.isArray(cruda.filas)) {
    problemas.push(`falta la tabla ${nombre} (con campos y filas)`);
    return [];
  }
  const campos = cruda.campos as unknown[];
  const faltan = Object.keys(esquema).filter((c) => !campos.includes(c));
  if (faltan.length) {
    problemas.push(`${nombre}: faltan los campos ${faltan.join(', ')}`);
    return [];
  }
  const indice = Object.keys(esquema).map(
    (c) => [c, campos.indexOf(c), esquema[c]] as const,
  );
  const filas: T[] = [];
  let malas = 0;
  for (const [i, fila] of (cruda.filas as unknown[]).entries()) {
    if (!Array.isArray(fila) || fila.length !== campos.length) {
      if (malas++ < 5)
        problemas.push(`${nombre}: la fila ${i + 1} no trae sus campos`);
      continue;
    }
    const o: Record<string, unknown> = {};
    for (const [c, k, tipo] of indice) {
      const v: unknown = fila[k];
      if (!esTipo(v, tipo)) {
        if (malas++ < 5)
          problemas.push(
            `${nombre}: la fila ${i + 1} trae ${c} = ${JSON.stringify(v)} (se espera ${tipo})`,
          );
      }
      o[c] = v;
    }
    filas.push(o as T);
  }
  return filas;
}

/**
 * Lee y revisa la base (el .json.gz o el JSON ya descomprimido). Regresa la
 * base y la lista de problemas (vacía = se puede usar).
 */
export function leerBase(datos: Buffer | Uint8Array): {
  base: Base;
  problemas: string[];
} {
  const bytes = Buffer.from(datos.buffer, datos.byteOffset, datos.byteLength);
  const texto = (
    bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes
  ).toString('utf8');
  const crudo = JSON.parse(texto) as {
    formato?: unknown;
    fuente?: Record<string, unknown>;
    consulta?: Record<string, unknown>;
    tablas?: Record<string, TablaCruda>;
    inventario?: TablaCruda;
    apoyo?: (Record<string, TablaCruda> & { inicio?: unknown }) | null;
  };
  const problemas: string[] = [];
  if (crudo.formato !== FORMATO_BASE)
    problemas.push(
      `formato ${JSON.stringify(crudo.formato)}, se espera "${FORMATO_BASE}"`,
    );
  const txt = (v: unknown) => (typeof v === 'string' ? v : '');
  const fuente = {
    archivo: txt(crudo.fuente?.archivo),
    sha256: txt(crudo.fuente?.sha256),
    inicio: txt(crudo.fuente?.inicio),
    fin: txt(crudo.fuente?.fin),
  };
  if (!fuente.archivo) problemas.push('falta el archivo de la lectura');
  if (!/^[0-9a-f]{64}$/.test(fuente.sha256))
    problemas.push('el sha256 de la lectura no es válido');
  if (!FECHA.test(fuente.inicio) || !FECHA.test(fuente.fin))
    problemas.push('la lectura no dice cuándo empezó y terminó');
  else if (fuente.fin < fuente.inicio)
    problemas.push('la lectura termina antes de empezar');
  const consulta = {
    desde: txt(crudo.consulta?.desde),
    hasta: txt(crudo.consulta?.hasta),
  };
  if (!FECHA.test(consulta.desde) || !FECHA.test(consulta.hasta))
    problemas.push('falta el rango de la consulta (desde y hasta)');
  else if (consulta.desde >= consulta.hasta)
    problemas.push('el rango de la consulta está al revés');
  else if (fuente.inicio && consulta.hasta > fuente.inicio)
    problemas.push(
      'la consulta llega más allá de la lectura de Maximo: después de leerla no se sabe qué pasó',
    );

  const tablas = crudo.tablas ?? {};
  const leer = <K extends keyof Tablas>(k: K): Tablas[K] =>
    leerTabla<Tablas[K][number]>(
      k,
      tablas[k],
      ESQUEMA[k],
      problemas,
    ) as Tablas[K];
  const t: Tablas = {
    MATRECTRANS: leer('MATRECTRANS'),
    MATUSETRANS: leer('MATUSETRANS'),
    INVTRANS: leer('INVTRANS'),
    INVBALANCES: leer('INVBALANCES'),
    INVENTORY: leer('INVENTORY'),
    EXCHANGE: leer('EXCHANGE'),
    ITEM: leer('ITEM'),
    PO: leer('PO'),
    LOCATIONS: leer('LOCATIONS'),
  };
  for (const k of INDISPENSABLES)
    if (tablas[k] && !t[k].length) problemas.push(`${k} viene vacía`);
  const inventario = leerTabla<SuInventario>(
    'inventario',
    crudo.inventario,
    ESQUEMA_INVENTARIO,
    problemas,
  );
  let apoyo: Apoyo | null = null;
  if (crudo.apoyo) {
    apoyo = {
      inicio: txt(crudo.apoyo.inicio),
      CLASSSTRUCTURE: leerTabla<Clase>(
        'apoyo.CLASSSTRUCTURE',
        crudo.apoyo.CLASSSTRUCTURE,
        ESQUEMA_APOYO.CLASSSTRUCTURE,
        problemas,
      ),
      INVUSE: leerTabla<DocumentoUso>(
        'apoyo.INVUSE',
        crudo.apoyo.INVUSE,
        ESQUEMA_APOYO.INVUSE,
        problemas,
      ),
      INVUSELINE: leerTabla<LineaDocumentoUso>(
        'apoyo.INVUSELINE',
        crudo.apoyo.INVUSELINE,
        ESQUEMA_APOYO.INVUSELINE,
        problemas,
      ),
    };
    if (!FECHA.test(apoyo.inicio))
      problemas.push('la descarga de apoyo no dice cuándo se leyó');
  }
  const base: Base = {
    formato: txt(crudo.formato),
    fuente,
    consulta,
    t,
    inventario,
    apoyo,
  };
  return { base, problemas };
}

/** Cuántas filas trae cada tabla (para el resumen de la carga). */
export function filasPorTabla(base: Base): Record<string, number> {
  return {
    ...Object.fromEntries(
      Object.entries(base.t).map(([k, v]) => [k, (v as unknown[]).length]),
    ),
    inventario: base.inventario.length,
    ...(base.apoyo
      ? {
          CLASSSTRUCTURE: base.apoyo.CLASSSTRUCTURE.length,
          INVUSE: base.apoyo.INVUSE.length,
          INVUSELINE: base.apoyo.INVUSELINE.length,
        }
      : {}),
  };
}
