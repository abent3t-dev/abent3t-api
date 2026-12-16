/**
 * Almacén — el cálculo de las consultas a cualquier fecha y hora, con un
 * Maximo de juguete (sin datos del cliente). Prueba lo que se corrigió el
 * 2-dic para cortes anteriores al 9-nov (movimientos sin almacén, traslados
 * por pieza, la cancelación en la zona, la zona contada una vez y los saldos
 * negativos), la valuación, las devoluciones sin OT y el Excel. Que el
 * cálculo dé lo mismo que el de documentation/inventario_henry/ con la
 * lectura real se revisa allá (pruebas/comparar_api.ts, ver ALMACEN.md).
 */
import * as ExcelJS from 'exceljs';
import { gzipSync } from 'zlib';
import { ESQUEMA, leerBase, type Tablas } from './base';
import { crearModelo } from './calculo';
import { desdeDe } from './devoluciones';
import { nombreExcel } from './excel';
import { Motor } from './motor';
import { fechaLarga } from './notas';
import { calcularCorte, paraPlataforma } from './reporte';
import { cortesDeRevision, revisarCorte } from './revision';

type Fila = Record<string, unknown>;
const VACIO = { texto: '', numero: 0, fecha: '', bool: false };

/** La base por columnas, como la arma exportar_base.js; lo que no se da va vacío. */
function armarBase(
  t: Partial<Record<keyof Tablas, Fila[]>>,
  extra: Fila = {},
): Buffer {
  return gzipSync(
    JSON.stringify({
      formato: 'almacen-base/1',
      fuente: {
        archivo: 'inventario_maximo_prueba.json.gz',
        sha256: 'a'.repeat(64),
        inicio: '2026-11-18T16:29:35',
        fin: '2026-11-18T16:37:57',
      },
      consulta: { desde: '2019-01-01T00:00:00', hasta: '2026-11-18T16:29:00' },
      tablas: Object.fromEntries(
        Object.entries(ESQUEMA).map(([k, e]) => [
          k,
          {
            campos: Object.keys(e),
            filas: (t[k as keyof Tablas] ?? []).map((o) =>
              Object.entries(e).map(([c, tipo]) => o[c] ?? VACIO[tipo]),
            ),
          },
        ]),
      ),
      inventario: {
        campos: ['parte', 'descripcion', 'fisico', 'clasificacion'],
        filas: [['A1', 'ARTÍCULO A1 (su reporte)', 'A-01', 'PARTES \\ MEC']],
      },
      apoyo: null,
      ...extra,
    }),
  );
}

const recepcion = (o: Fila): Fila => ({
  ISSUETYPE: 'RECEIPT',
  CURRENCYCODE: 'USD',
  CONVERSION: 1,
  RECEIVEDUNIT: 'UN',
  ...o,
  TRANSDATE: o.TRANSDATE ?? o.ACTUALDATE,
});
const traslado = (o: Fila): Fila => ({
  ISSUETYPE: 'TRANSFER',
  CURRENCYCODE: 'USD',
  ...o,
  ACTUALDATE: o.ACTUALDATE ?? o.TRANSDATE,
});

/**
 * El mundo de juguete (lectura del 18-nov-2026):
 *  - A1: recibido 10 (mar, 5 USD) y 5 (jul, 6 USD) en CENTRAL; salen 4 (ago);
 *    regresa 1 sin OT (20-oct); 3 más (oct, 7 USD) siguen en la zona.
 *  - T1 (herramienta): 2 recibidas en la zona (ago, 100 MXN) que pasan a
 *    CENTRAL el 1-sep con el traslado desde la zona y dos traslados por pieza.
 *  - B1: recibido en la zona y cancelado 5 minutos después; Maximo le pone
 *    CENTRAL a la cancelación.
 *  - C1: 2 a CENTRAL (1-jun, 10 MXN), trasladadas a MAAB1 el 10-jun, y una
 *    salida de MAAB1 con fecha real del 5-jun capturada después.
 *  - Una compra de servicio sin artículo ni almacén, de salida directa.
 */
const T: Partial<Record<keyof Tablas, Fila[]>> = {
  LOCATIONS: [
    { LOCATION: 'CENTRAL', DESCRIPTION: 'Almacén central', TYPE: 'STOREROOM' },
    { LOCATION: 'CONT-1', DESCRIPTION: 'Contenedor', TYPE: 'STOREROOM' },
    { LOCATION: 'MAAB1', DESCRIPTION: 'Caja de herramientas', TYPE: 'LABOR' },
    { LOCATION: 'ZONA_RECEPCION', DESCRIPTION: 'Recepción', TYPE: 'HOLDING' },
  ],
  EXCHANGE: [
    {
      EXCHANGEID: 1,
      CURRENCYCODE: 'USD',
      CURRENCYCODETO: 'MXN',
      EXCHANGERATE: 18,
      ACTIVEDATE: '2026-01-01T00:00:00',
      EXPIREDATE: '2026-05-31T23:59:59',
    },
    {
      EXCHANGEID: 2,
      CURRENCYCODE: 'USD',
      CURRENCYCODETO: 'MXN',
      EXCHANGERATE: 20,
      ACTIVEDATE: '2026-06-01T00:00:00',
      EXPIREDATE: '2026-12-31T23:59:59',
    },
  ],
  ITEM: [
    {
      ITEMNUM: 'A1',
      DESCRIPTION: 'A1 en ITEM',
      ISSUEUNIT: 'UN',
      ITEMTYPE: 'ITEM',
    },
    {
      ITEMNUM: 'T1',
      DESCRIPTION: 'Torquímetro',
      ISSUEUNIT: 'UN',
      ITEMTYPE: 'TOOL',
    },
    {
      ITEMNUM: 'B1',
      DESCRIPTION: 'Válvula',
      ISSUEUNIT: 'UN',
      ITEMTYPE: 'ITEM',
    },
    {
      ITEMNUM: 'C1',
      DESCRIPTION: 'Guantes',
      ISSUEUNIT: 'PAR',
      ITEMTYPE: 'ITEM',
    },
  ],
  INVENTORY: [
    { ITEMNUM: 'A1', LOCATION: 'CENTRAL', ISSUEUNIT: 'UN' },
    { ITEMNUM: 'T1', LOCATION: 'CENTRAL', ISSUEUNIT: 'UN' },
    { ITEMNUM: 'C1', LOCATION: 'CENTRAL', ISSUEUNIT: 'PAR' },
    { ITEMNUM: 'C1', LOCATION: 'MAAB1', ISSUEUNIT: 'PAR' },
  ],
  // El alta de C1 en CENTRAL, sin saldo (como las de Maximo): no mueve nada.
  INVTRANS: [
    {
      ITEMNUM: 'C1',
      TRANSTYPE: 'INSERTITEM',
      QUANTITY: 0,
      STORELOC: 'CENTRAL',
      TRANSDATE: '2026-05-30T10:00:00',
    },
  ],
  INVBALANCES: [
    { ITEMNUM: 'A1', LOCATION: 'CENTRAL', CURBAL: 12 },
    { ITEMNUM: 'T1', LOCATION: 'CENTRAL', CURBAL: 2 },
    { ITEMNUM: 'C1', LOCATION: 'CENTRAL', CURBAL: 0 },
    { ITEMNUM: 'C1', LOCATION: 'MAAB1', CURBAL: 0 },
  ],
  MATRECTRANS: [
    recepcion({
      MATRECTRANSID: 1,
      ITEMNUM: 'A1',
      QUANTITY: 10,
      TOSTORELOC: 'CENTRAL',
      ACTUALDATE: '2026-03-01T10:00:00',
      CURRENCYUNITCOST: 5,
      UNITCOST: 5,
      EXCHANGERATE2: 17.5,
      PONUM: 'PO1',
      POLINENUM: 1,
    }),
    recepcion({
      MATRECTRANSID: 2,
      ITEMNUM: 'A1',
      QUANTITY: 5,
      TOSTORELOC: 'CENTRAL',
      ACTUALDATE: '2026-07-01T10:00:00',
      CURRENCYUNITCOST: 6,
      UNITCOST: 6,
    }),
    recepcion({
      MATRECTRANSID: 3,
      ITEMNUM: 'T1',
      QUANTITY: 2,
      TOSTORELOC: 'ZONA_RECEPCION',
      ACTUALDATE: '2026-08-01T10:00:00',
      CURRENCYCODE: 'MXN',
      CURRENCYUNITCOST: 100,
      UNITCOST: 5,
    }),
    traslado({
      MATRECTRANSID: 4,
      ITEMNUM: 'T1',
      QUANTITY: 1,
      TOSTORELOC: 'CENTRAL',
      RECEIPTREF: 3,
      ACTUALDATE: '2026-08-01T10:00:00',
      TRANSDATE: '2026-09-01T09:00:00',
    }),
    traslado({
      MATRECTRANSID: 5,
      ITEMNUM: 'T1',
      QUANTITY: 1,
      TOSTORELOC: 'CENTRAL',
      RECEIPTREF: 3,
      ACTUALDATE: '2026-08-01T10:00:00',
      TRANSDATE: '2026-09-01T09:00:00',
    }),
    traslado({
      MATRECTRANSID: 6,
      ITEMNUM: 'T1',
      QUANTITY: 2,
      FROMSTORELOC: 'ZONA_RECEPCION',
      TOSTORELOC: 'CENTRAL',
      RECEIPTREF: 3,
      ACTUALDATE: '2026-08-01T10:00:00',
      TRANSDATE: '2026-09-01T09:00:01',
    }),
    recepcion({
      MATRECTRANSID: 7,
      ITEMNUM: 'A1',
      QUANTITY: 3,
      TOSTORELOC: 'ZONA_RECEPCION',
      ACTUALDATE: '2026-10-01T10:00:00',
      CURRENCYUNITCOST: 7,
      UNITCOST: 7,
    }),
    recepcion({
      MATRECTRANSID: 8,
      ITEMNUM: 'B1',
      QUANTITY: 1,
      TOSTORELOC: 'ZONA_RECEPCION',
      ACTUALDATE: '2026-05-01T09:00:00',
      CURRENCYUNITCOST: 50,
      UNITCOST: 50,
    }),
    recepcion({
      MATRECTRANSID: 9,
      ITEMNUM: 'B1',
      ISSUETYPE: 'VOIDRECEIPT',
      QUANTITY: -1,
      TOSTORELOC: 'CENTRAL',
      RECEIPTREF: 8,
      ACTUALDATE: '2026-05-01T09:05:00',
      CURRENCYUNITCOST: 50,
    }),
    recepcion({
      MATRECTRANSID: 10,
      QUANTITY: 1,
      ISSUE: true,
      ACTUALDATE: '2026-04-01T10:00:00',
      CURRENCYCODE: 'MXN',
      CURRENCYUNITCOST: 3000,
      DESCRIPTION: 'Servicio de grúa',
    }),
    recepcion({
      MATRECTRANSID: 12,
      ITEMNUM: 'C1',
      QUANTITY: 2,
      TOSTORELOC: 'CENTRAL',
      ACTUALDATE: '2026-06-01T10:00:00',
      CURRENCYCODE: 'MXN',
      CURRENCYUNITCOST: 10,
    }),
    traslado({
      MATRECTRANSID: 13,
      ITEMNUM: 'C1',
      QUANTITY: 2,
      FROMSTORELOC: 'CENTRAL',
      TOSTORELOC: 'MAAB1',
      TRANSDATE: '2026-06-10T10:00:00',
    }),
  ],
  MATUSETRANS: [
    {
      MATUSETRANSID: 1,
      ITEMNUM: 'A1',
      ISSUETYPE: 'ISSUE',
      QUANTITY: -4,
      STORELOC: 'CENTRAL',
      ACTUALDATE: '2026-08-15T10:00:00',
      TRANSDATE: '2026-08-15T10:00:00',
      UNITCOST: 5,
      REFWO: 'WO1',
      DESCRIPTION: 'A1 salida',
    },
    {
      MATUSETRANSID: 2,
      ITEMNUM: 'A1',
      ISSUETYPE: 'RETURN',
      QUANTITY: 1,
      STORELOC: 'CENTRAL',
      ACTUALDATE: '2026-10-20T10:00:00',
      TRANSDATE: '2026-10-20T10:00:00',
      UNITCOST: 5,
      INVUSEID: 17442,
      DESCRIPTION: 'A1 devolución',
    },
    {
      MATUSETRANSID: 3,
      ISSUETYPE: 'ISSUE',
      QUANTITY: -1,
      ACTUALDATE: '2026-04-01T10:00:00',
      TRANSDATE: '2026-04-01T10:00:00',
      MATRECTRANSID: 10,
      DESCRIPTION: 'Servicio de grúa',
    },
    {
      MATUSETRANSID: 4,
      ITEMNUM: 'C1',
      ISSUETYPE: 'ISSUE',
      QUANTITY: -2,
      STORELOC: 'MAAB1',
      ACTUALDATE: '2026-06-05T10:00:00',
      TRANSDATE: '2026-06-12T10:00:00',
      UNITCOST: 0.5,
      REFWO: 'WO2',
    },
    {
      MATUSETRANSID: 5,
      ISSUETYPE: 'RETURN',
      QUANTITY: 1,
      ACTUALDATE: '2026-04-02T10:00:00',
      TRANSDATE: '2026-04-02T10:00:00',
      MATRECTRANSID: 10,
      DESCRIPTION: 'Servicio de grúa (devuelto)',
    },
  ],
};
const DATOS = armarBase(T);
const { base } = leerBase(DATOS);
const FIN = '2026-11-18T16:29:00';

describe('Almacén — la base', () => {
  it('se lee sin problemas', () => {
    expect(leerBase(DATOS).problemas).toEqual([]);
    expect(base.t.MATRECTRANS).toHaveLength(12);
    expect(base.inventario[0].parte).toBe('A1');
  });

  it('dice qué falta: formato, campos, tipos y un rango que llega después de la lectura', () => {
    const malo = armarBase(
      { ...T, ITEM: [{ ITEMNUM: 7 }] },
      {
        formato: 'otro',
        consulta: {
          desde: '2019-01-01T00:00:00',
          hasta: '2026-11-19T00:00:00',
        },
      },
    );
    const p = leerBase(malo).problemas.join(' | ');
    expect(p).toMatch(/formato "otro"/);
    expect(p).toMatch(/ITEM: la fila 1 trae ITEMNUM = 7/);
    expect(p).toMatch(/más allá de la lectura/);
    const sinCampo = {
      formato: 'almacen-base/1',
      tablas: { ITEM: { campos: ['ITEMNUM'], filas: [] } },
    };
    expect(
      leerBase(Buffer.from(JSON.stringify(sinCampo))).problemas.join(' | '),
    ).toMatch(/ITEM: faltan los campos DESCRIPTION/);
  });
});

describe('Almacén — el saldo a un corte', () => {
  it('al momento de la lectura es el saldo de Maximo', () => {
    const m = crearModelo(base, FIN);
    expect(Object.fromEntries(m.saldo)).toEqual({
      'A1|CENTRAL': 12,
      'T1|CENTRAL': 2,
    });
    expect(m.negativos).toEqual([]);
  });

  it('los traslados por pieza de un activo no se cuentan dos veces', () => {
    const m = crearModelo(base, '2026-08-20T00:00:00');
    expect(m.saldo.get('T1|CENTRAL')).toBeUndefined();
    expect(m.negativos).toEqual([]);
    // Lo que seguía en la zona sale de la recepción, una sola vez.
    const { capas } = m.cubrirTodo();
    expect(
      capas
        .filter((c) => c.art === 'T1')
        .map((c) => [c.loc, c.cantidad, c.origen]),
    ).toEqual([['ZONA_RECEPCION', 2, 'entrada']]);
  });

  it('la cancelación de lo que seguía en la zona no deja saldo en CENTRAL', () => {
    const m = crearModelo(base, '2026-05-01T09:02:00');
    expect(m.saldo.get('B1|CENTRAL')).toBeUndefined();
    expect(m.recepciones.find((e) => e.id === 8)?.enZona).toBe(1);
  });

  it('los movimientos sin almacén no crean ubicaciones', () => {
    const m = crearModelo(base, '2026-03-31T00:00:00');
    expect([...m.saldo.keys()].every((k) => /\|(CENTRAL|MAAB1)$/.test(k))).toBe(
      true,
    );
  });

  it('una salida con fecha real anterior a la llegada del material queda como saldo negativo y no entra', () => {
    const m = crearModelo(base, '2026-06-07T00:00:00');
    expect(m.negativos).toEqual([{ art: 'C1', loc: 'MAAB1', saldo: -2 }]);
    expect(m.saldo.get('C1|CENTRAL')).toBe(2);
    expect(m.cubrirTodo().capas.some((c) => c.loc === 'MAAB1')).toBe(false);
  });
});

describe('Almacén — el reporte a un corte', () => {
  it('valúa de la recepción más reciente a la más antigua, con el tipo de cambio del día', () => {
    const { filas } = calcularCorte(base, FIN);
    const a1 = filas.existencias.filter(
      (x) => x.parte === 'A1' && x.almacen === 'CENTRAL',
    );
    expect(a1.map((x) => [x.cantidad, x.costo, x.tc, x.tcOC])).toEqual([
      [5, 6, 20, 20],
      [7, 5, 18, 17.5],
    ]);
    expect(a1[0].descripcion).toBe('ARTÍCULO A1 (su reporte)');
    expect(a1[0].fisico).toBe('A-01');
    expect(a1[0].enSuInventario).toBe(true);
    // La zona: las 3 de octubre, con su recepción.
    const zona = filas.existencias.filter(
      (x) => x.almacen === 'ZONA_RECEPCION',
    );
    expect(zona.map((x) => [x.parte, x.cantidad, x.grupo])).toEqual([
      ['A1', 3, 'Zona de recepción'],
    ]);
    const total = filas.existencias.reduce(
      (s, x) => s + x.costo * x.cantidad * x.tc,
      0,
    );
    expect(total).toBeCloseTo(
      5 * 6 * 20 + 7 * 5 * 18 + 2 * 100 + 3 * 7 * 20,
      6,
    );
    expect(filas.sinCosto).toEqual([]);
  });

  it('las devoluciones sin OT van del día 1 del mes anterior al corte, y las sin almacén no entran', () => {
    expect(desdeDe('2026-11-09T08:00:00')).toBe('2026-10-01T00:00:00');
    expect(desdeDe('2027-01-15T10:00:00')).toBe('2026-12-01T00:00:00');
    const nov = calcularCorte(base, FIN).filas;
    expect(nov.desde).toBe('2026-10-01T00:00:00');
    expect(nov.dev.lineas.map((l) => [l.parte, l.cantidad, l.como])).toEqual([
      ['A1', 1, 'Con la recepción del mismo costo en dólares'],
    ]);
    expect(nov.dev.totales.antes).toBe(0);
    const oct = calcularCorte(base, '2026-10-10T00:00:00').filas;
    expect(oct.dev.lineas).toEqual([]);
  });

  it('las compras sin artículo van sin parte y con su descripción, y su devolución al proveedor no es una devolución al almacén', () => {
    const { filas } = calcularCorte(base, FIN);
    expect(
      filas.entradas.filter((x) => !x.parte).map((x) => x.descripcion),
    ).toEqual(['Servicio de grúa']);
    expect(
      filas.salidas
        .filter((x) => !x.parte)
        .map((x) => [x.descripcion, x.tipo, x.almacen]),
    ).toEqual([
      ['Servicio de grúa', 'Salida directa de una recepción', '-'],
      [
        'Servicio de grúa (devuelto)',
        'Devolución al proveedor (compra de salida directa)',
        '-',
      ],
    ]);
  });

  it('para la plataforma, con la forma de un corte cargado', () => {
    const { existencias, devoluciones } = paraPlataforma(
      calcularCorte(base, FIN).filas,
    );
    expect(existencias.map((x) => x.orden)).toEqual(
      existencias.map((_, i) => i + 1),
    );
    const t1 = existencias.find((x) => x.parte === 'T1')!;
    expect(t1).toMatchObject({
      almacen: 'CENTRAL',
      moneda: 'MXN',
      tipoCambio: 1,
      importePesos: 200,
      herramienta: true,
      enSuInventario: false,
      motivo: null,
    });
    expect(devoluciones[0]).toMatchObject({
      documento: 'id 17442',
      documentoDescripcion: null,
      observacion: null,
      importePesos: 90,
      // Había salido 4 (15-ago) y regresó 1, con costo en Maximo: ninguna marca.
      salioAntes: 4,
      marcas: [],
    });
  });
});

describe('Almacén — la zona de recepción, por cantidad', () => {
  // P1: 10 recibidas en la zona (1-feb), 8 pasan a CENTRAL (3-feb) y las 2 rechazadas se devuelven al proveedor desde la zona (5-feb),
  // con CENTRAL en la devolución, como la 26607. Q1: 3 recibidas en la zona que salen a CONT-1 solo con un traslado sin almacén de
  // origen (sin el traslado desde la zona que lo repita).
  const conZona = leerBase(
    armarBase({
      ...T,
      MATRECTRANS: [
        ...T.MATRECTRANS!,
        recepcion({
          MATRECTRANSID: 101,
          ITEMNUM: 'P1',
          QUANTITY: 10,
          TOSTORELOC: 'ZONA_RECEPCION',
          ACTUALDATE: '2026-02-01T10:00:00',
          CURRENCYCODE: 'MXN',
          CURRENCYUNITCOST: 50,
        }),
        traslado({
          MATRECTRANSID: 102,
          ITEMNUM: 'P1',
          QUANTITY: 8,
          FROMSTORELOC: 'ZONA_RECEPCION',
          TOSTORELOC: 'CENTRAL',
          RECEIPTREF: 101,
          TRANSDATE: '2026-02-03T10:00:00',
        }),
        recepcion({
          MATRECTRANSID: 103,
          ITEMNUM: 'P1',
          ISSUETYPE: 'RETURN',
          QUANTITY: -2,
          TOSTORELOC: 'CENTRAL',
          RECEIPTREF: 101,
          ACTUALDATE: '2026-02-05T10:00:00',
          CURRENCYCODE: 'MXN',
          CURRENCYUNITCOST: 50,
        }),
        recepcion({
          MATRECTRANSID: 104,
          ITEMNUM: 'Q1',
          QUANTITY: 3,
          TOSTORELOC: 'ZONA_RECEPCION',
          ACTUALDATE: '2026-02-01T10:00:00',
          CURRENCYCODE: 'MXN',
          CURRENCYUNITCOST: 20,
        }),
        traslado({
          MATRECTRANSID: 105,
          ITEMNUM: 'Q1',
          QUANTITY: 3,
          TOSTORELOC: 'CONT-1',
          RECEIPTREF: 104,
          TRANSDATE: '2026-02-04T10:00:00',
        }),
      ],
      INVBALANCES: [
        ...T.INVBALANCES!,
        { ITEMNUM: 'P1', LOCATION: 'CENTRAL', CURBAL: 8 },
        { ITEMNUM: 'Q1', LOCATION: 'CONT-1', CURBAL: 3 },
      ],
    }),
  ).base;

  it('lo devuelto desde la zona no se resta de CENTRAL aunque Maximo diga CENTRAL', () => {
    const m = crearModelo(conZona, '2026-02-04T00:00:00');
    expect(m.saldo.get('P1|CENTRAL')).toBe(8);
    expect(m.recepciones.find((e) => e.id === 101)?.enZona).toBe(2);
    const despues = crearModelo(conZona, '2026-02-10T00:00:00');
    expect(despues.saldo.get('P1|CENTRAL')).toBe(8);
    expect(despues.recepciones.find((e) => e.id === 101)?.enZona).toBe(0);
  });

  it('un traslado sin almacén de origen que no repite otro saca de la zona (no se cuenta dos veces)', () => {
    const antes = crearModelo(conZona, '2026-02-03T00:00:00');
    expect(antes.saldo.get('Q1|CONT-1')).toBeUndefined();
    expect(antes.recepciones.find((e) => e.id === 104)?.enZona).toBe(3);
    const despues = crearModelo(conZona, '2026-02-10T00:00:00');
    expect(despues.saldo.get('Q1|CONT-1')).toBe(3);
    expect(despues.recepciones.find((e) => e.id === 104)?.enZona).toBe(0);
  });

  it('cada cierre de mes pasa la revisión', () => {
    const cortes = cortesDeRevision(conZona);
    expect(cortes[0]).toBe('2019-01-31T23:59:59');
    expect(cortes.slice(-2)).toEqual([
      '2026-11-18T16:29:00',
      '2026-11-18T16:29:35',
    ]);
    for (const c of [...cortes, '2026-02-04T00:00:00'])
      expect(revisarCorte(conZona, c).problemas).toEqual([]);
  });

  it('con el rango hasta antes de la lectura, el saldo de Maximo se revisa al momento de la lectura', () => {
    const cortada = leerBase(
      armarBase(T, {
        consulta: {
          desde: '2019-01-01T00:00:00',
          hasta: '2026-10-15T23:59:00',
        },
      }),
    ).base;
    const cortes = cortesDeRevision(cortada);
    expect(cortes.slice(-3)).toEqual([
      '2026-09-30T23:59:59',
      '2026-10-15T23:59:00',
      '2026-11-18T16:29:35',
    ]);
    for (const c of cortes)
      expect(revisarCorte(cortada, c).problemas).toEqual([]);
    // A su último momento falta la devolución del 20-oct: ahí no es el saldo de hoy.
    expect(
      crearModelo(cortada, '2026-10-15T23:59:00').saldo.get('A1|CENTRAL'),
    ).toBe(11);
  });

  it('la revisión ve lo que no cuadra: un saldo de hoy que no explica ningún movimiento en la zona', () => {
    const rara = leerBase(
      armarBase({
        ...T,
        INVBALANCES: [
          ...T.INVBALANCES!,
          { ITEMNUM: 'A1', LOCATION: 'ZONA_RECEPCION', CURBAL: 1 },
        ],
      }),
    ).base;
    expect(revisarCorte(rara, FIN).problemas.join(' | ')).toMatch(
      /saldos sin almacén o en la zona/,
    );
  });
});

describe('Almacén — el motor y el Excel', () => {
  it('nombra el Excel con la fecha y la hora, en ASCII', () => {
    expect(nombreExcel('2026-10-05T15:50:00')).toBe(
      'Inventario al corte 5-oct-2026 3-50 pm (consulta).xlsx',
    );
    expect(nombreExcel('2026-11-09T08:00:00')).toBe(
      'Inventario al corte 9-nov-2026 8 am (consulta).xlsx',
    );
    expect(nombreExcel('2026-11-09T00:30:00')).toMatch(/ 12-30 am /);
    expect(fechaLarga('2026-10-05T15:50:00')).toBe(
      '5 de octubre de 2026 a las 3:50 p. m.',
    );
  });

  it('guarda los últimos cortes y no calcula dos veces el mismo', () => {
    const motor = new Motor();
    motor.cargar('b1', DATOS);
    const r = motor.consulta('b1', FIN);
    expect(motor.consulta('b1', FIN)).toBe(r);
    expect(r.totales).toMatchObject({ articulos: 2, sinValuarArticulos: 0 });
    expect(r.ubicaciones.map((u) => u.clave)).toEqual([
      'CENTRAL',
      'ZONA_RECEPCION',
    ]);
    expect(() => motor.consulta('otra', FIN)).toThrow(/no está cargada/);
  });

  it('no usa una base con problemas', () => {
    expect(() =>
      new Motor().cargar('b1', armarBase(T, { formato: 'otro' })),
    ).toThrow(/no se puede usar/);
  });

  it('arma el Excel con sus hojas, y "Saldos negativos" solo cuando los hay', async () => {
    const motor = new Motor();
    motor.cargar('b1', DATOS);
    const hojas = async (corte: string) => {
      const wb = new ExcelJS.Workbook();
      const x = await motor.excel('b1', corte);
      await wb.xlsx.load(Buffer.from(x.archivo) as unknown as ArrayBuffer);
      return wb;
    };
    const fin = await hojas(FIN);
    expect(fin.worksheets.map((w) => w.name)).toEqual([
      'Resumen',
      'Existencias al corte',
      'Sin costo',
      'Devoluciones sin OT',
      'Devoluciones por artículo',
      'Entradas',
      'Salidas',
      'Notas',
    ]);
    expect(fin.getWorksheet('Resumen')!.getRow(1).getCell(1).value).toBe(
      'Inventario al corte del 18 de noviembre de 2026 a las 4:29 p. m.',
    );
    const junio = await hojas('2026-06-07T00:00:00');
    const neg = junio.getWorksheet('Saldos negativos')!;
    expect(neg.getRow(2).values).toEqual(
      expect.arrayContaining(['MAAB1', 'C1', -2]),
    );
  });
});
