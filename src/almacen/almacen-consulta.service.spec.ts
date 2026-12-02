import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { gzipSync } from 'zlib';
import { AlmacenConsultaService } from './almacen-consulta.service';
import { ESQUEMA, type Tablas } from './consulta/base';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Las consultas a cualquier fecha y hora, con la base en un Prisma simulado:
 * el rango, la validación del corte, la forma de la respuesta (la de un corte
 * cargado), el filtro de almacén y el Excel. En las pruebas el cálculo corre
 * en el mismo proceso (no está el hilo compilado); el cálculo en sí lo prueba
 * consulta/consulta.spec.ts.
 */
type Fila = Record<string, unknown>;
const VACIO = { texto: '', numero: 0, fecha: '', bool: false };
const T: Partial<Record<keyof Tablas, Fila[]>> = {
  LOCATIONS: [
    { LOCATION: 'CENTRAL', DESCRIPTION: 'Almacén central', TYPE: 'STOREROOM' },
    { LOCATION: 'CONT-1', DESCRIPTION: 'Contenedor', TYPE: 'STOREROOM' },
    { LOCATION: 'MAAB1', DESCRIPTION: 'Caja de herramientas', TYPE: 'LABOR' },
  ],
  EXCHANGE: [
    {
      EXCHANGEID: 1,
      CURRENCYCODE: 'USD',
      CURRENCYCODETO: 'MXN',
      EXCHANGERATE: 20,
      ACTIVEDATE: '2026-01-01T00:00:00',
      EXPIREDATE: '2026-12-31T23:59:59',
    },
  ],
  ITEM: [
    { ITEMNUM: 'A1', DESCRIPTION: 'Rodamiento', ISSUEUNIT: 'UN' },
    { ITEMNUM: 'B1', DESCRIPTION: 'Aceite', ISSUEUNIT: 'L' },
  ],
  INVENTORY: [
    { ITEMNUM: 'A1', LOCATION: 'CENTRAL', ISSUEUNIT: 'UN' },
    { ITEMNUM: 'B1', LOCATION: 'CONT-1', ISSUEUNIT: 'L' },
  ],
  INVBALANCES: [
    { ITEMNUM: 'A1', LOCATION: 'CENTRAL', CURBAL: 4 },
    { ITEMNUM: 'B1', LOCATION: 'CONT-1', CURBAL: 30 },
  ],
  INVTRANS: [
    {
      ITEMNUM: 'B1',
      TRANSTYPE: 'INSERTITEM',
      QUANTITY: 30,
      STORELOC: 'CONT-1',
      TRANSDATE: '2025-06-01T10:00:00',
    },
  ],
  MATRECTRANS: [
    {
      MATRECTRANSID: 1,
      ITEMNUM: 'A1',
      ISSUETYPE: 'RECEIPT',
      QUANTITY: 3,
      TOSTORELOC: 'CENTRAL',
      ACTUALDATE: '2026-09-01T10:00:00',
      TRANSDATE: '2026-09-01T10:00:00',
      CURRENCYCODE: 'USD',
      CURRENCYUNITCOST: 10,
      UNITCOST: 10,
      CONVERSION: 1,
    },
  ],
  MATUSETRANS: [
    {
      MATUSETRANSID: 1,
      ITEMNUM: 'A1',
      ISSUETYPE: 'RETURN',
      QUANTITY: 1,
      STORELOC: 'CENTRAL',
      ACTUALDATE: '2026-10-20T10:00:00',
      TRANSDATE: '2026-10-20T10:00:00',
      UNITCOST: 10,
      INVUSEID: 501,
    },
  ],
};
const DATOS = gzipSync(
  JSON.stringify({
    formato: 'almacen-base/1',
    fuente: {
      archivo: 'inventario_maximo_prueba.json.gz',
      sha256: 'b'.repeat(64),
      inicio: '2026-11-18T16:29:35',
      fin: '2026-11-18T16:37:57',
    },
    consulta: { desde: '2019-01-01T00:00:00', hasta: '2026-11-18T16:29:00' },
    tablas: Object.fromEntries(
      Object.entries(ESQUEMA).map(([k, e]) => [
        k,
        {
          campos: Object.keys(e),
          filas: (T[k as keyof Tablas] ?? []).map((o) =>
            Object.entries(e).map(([c, tipo]) => o[c] ?? VACIO[tipo]),
          ),
        },
      ]),
    ),
    inventario: {
      campos: ['parte', 'descripcion', 'fisico', 'clasificacion'],
      filas: [],
    },
    apoyo: null,
  }),
);
const BASE = {
  id: '22222222-2222-4222-8222-222222222222',
  lectura_archivo: 'inventario_maximo_prueba.json.gz',
  leido_desde: new Date('2026-11-18T16:29:35Z'),
  leido_hasta: new Date('2026-11-18T16:37:57Z'),
  consulta_desde: new Date('2019-01-01T00:00:00Z'),
  consulta_hasta: new Date('2026-11-18T16:29:00Z'),
  cargado_en: new Date('2026-12-02T20:00:00Z'),
};

function crear(base: typeof BASE | null = BASE) {
  const prisma = {
    almacen_bases: {
      findFirst: jest.fn().mockResolvedValue(base),
      findUnique: jest.fn().mockResolvedValue({ datos: DATOS }),
    },
  };
  const service = new AlmacenConsultaService(
    prisma as unknown as PrismaService,
  );
  return { service, prisma };
}

describe('AlmacenConsultaService', () => {
  it('sin base: no hay nada que consultar', async () => {
    const { service } = crear(null);
    expect(await service.rango()).toEqual({ disponible: false });
    await expect(service.detalle('2026-10-05T15:50')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('el rango sale de la base publicada', async () => {
    const { service } = crear();
    expect(await service.rango()).toEqual({
      disponible: true,
      desde: '2019-01-01T00:00:00',
      hasta: '2026-11-18T16:29:00',
      lectura: {
        archivo: 'inventario_maximo_prueba.json.gz',
        inicio: '2026-11-18T16:29:35',
        fin: '2026-11-18T16:37:57',
      },
      cargadaEn: '2026-12-02T20:00:00.000Z',
    });
  });

  it('rechaza un corte mal formado, una fecha que no existe o fuera del rango', async () => {
    const { service } = crear();
    for (const c of [
      'mañana',
      '2026-02-30T10:00',
      '2026-10-05T24:00',
      '2026-10-05 15:50',
    ])
      await expect(service.detalle(c)).rejects.toThrow(/no es válida/);
    for (const c of ['2026-11-18T16:30', '2018-12-31T23:59'])
      await expect(service.detalle(c)).rejects.toThrow(
        'Solo hay información de Maximo del 1 de enero de 2019 a las 12:00 a. m. al 18 de noviembre de 2026 a las 4:29 p. m.',
      );
  });

  it('regresa el corte con la forma de uno cargado, al minuto', async () => {
    const { service, prisma } = crear();
    const d = await service.detalle('2026-11-18T16:29:59');
    expect(d).toMatchObject({
      id: 'consulta-2026-11-18T16:29:00',
      almacen: 'TODOS',
      fechaCorte: '2026-11-18T16:29:00',
      versionReporte: 2,
      revision: null,
      archivo: {
        nombre: 'Inventario al corte 18-nov-2026 4-29 pm (consulta).xlsx',
        sha256: null,
      },
      filtro: null,
      almacenes: ['CENTRAL', 'CONT-1'],
      // Las 3 recibidas y la que regresó, valuada con esa misma recepción.
      totales: {
        pesos: 4 * 10 * 20,
        pesosOc: 4 * 10 * 20,
        articulos: 2,
        unidades: 34,
        sinValuarArticulos: 1,
        sinValuarUnidades: 30,
      },
      consulta: { desdeDevoluciones: '2026-10-01T00:00:00', negativos: [] },
    });
    expect(d.ubicaciones.map((u) => [u.clave, u.grupo])).toEqual([
      ['CENTRAL', 'CENTRAL'],
      ['CONT-1', 'Almacenes y contenedores'],
    ]);
    expect(d.notas[0]).toEqual([
      'Inventario al corte, calculado en la plataforma',
      '',
    ]);
    expect(d.resumen.ubicacion.map((g) => g.clave).sort()).toEqual([
      'CENTRAL',
      'CONT-1',
    ]);
    // Las existencias y las devoluciones del mismo corte no vuelven a leer la base ni a calcular.
    await service.existencias('2026-11-18T16:29');
    await service.devoluciones('2026-11-18T16:29');
    expect(prisma.almacen_bases.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.almacen_bases.findFirst).toHaveBeenCalledTimes(1);
  });

  it('filtra por almacén o por grupo, y rechaza uno que no está', async () => {
    const { service } = crear();
    const c = await service.detalle('2026-11-18T16:29', 'CENTRAL');
    expect(c.filtro).toBe('CENTRAL');
    expect(c.almacenes).toEqual(['CENTRAL']);
    expect(c.totales).toMatchObject({ articulos: 1, unidades: 4 });
    const g = await service.existencias(
      '2026-11-18T16:29',
      'Almacenes y contenedores',
    );
    expect(g.map((f) => [f.parte, f.almacen, f.motivo])).toEqual([
      ['B1', 'CONT-1', 'Sin compras en Maximo'],
    ]);
    await expect(
      service.detalle('2026-11-18T16:29', 'NO-EXISTE'),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Un almacén de Maximo o un grupo sin saldo a esa fecha: vacío, sin error (al mover la fecha con un filtro puesto).
    const vacio = await service.detalle('2026-11-18T16:29', 'MAAB1');
    expect(vacio.almacenes).toEqual(['MAAB1']);
    expect(vacio.totales.articulos).toBe(0);
    expect(
      await service.existencias('2026-11-18T16:29', 'Cajas de herramientas'),
    ).toEqual([]);
  });

  it('las devoluciones sin OT del periodo, con su resumen', async () => {
    const { service } = crear();
    const d = await service.devoluciones('2026-11-18T16:29');
    expect(d.lineas.map((l) => [l.parte, l.documento, l.importePesos])).toEqual(
      [['A1', 'id 501', 200]],
    );
    expect(d.resumen.totales).toMatchObject({ lineas: 1, centralLineas: 1 });
  });

  it('si el cálculo falla, el error llega con su mensaje en español, no como "Internal server error"', async () => {
    const { service, prisma } = crear();
    prisma.almacen_bases.findUnique.mockResolvedValue({
      datos: gzipSync(JSON.stringify({ formato: 'otro' })),
    });
    const e: unknown = await service
      .detalle('2026-10-05T15:50')
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(InternalServerErrorException);
    expect((e as Error).message).toMatch(
      /La base del almacén no se puede usar/,
    );
  });

  it('el Excel se genera al momento', async () => {
    const { service } = crear();
    const x = await service.excel('2026-10-05T15:50');
    expect(x.nombre).toBe(
      'Inventario al corte 5-oct-2026 3-50 pm (consulta).xlsx',
    );
    expect(x.archivo.subarray(0, 2).toString()).toBe('PK');
  });
});
