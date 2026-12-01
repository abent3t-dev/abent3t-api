import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SapDocQueryDto } from './dto/sap-doc-query.dto';
import { PrismaService } from '../prisma/prisma.service';
import { ErpAliasesService } from '../erp-aliases/erp-aliases.service';
import { TABLERO_MONTO_BASE } from '../common/sql/erp-views.sql';
import { SapRecordsService } from './sap-records.service';
import { SAP_PO_EXPORT_COLUMNS } from './sap-records.export';
import type { SapPurchaseOrderRow } from './sap-records.types';
import { NO_DISPONIBLE } from '../common/utils/excel-export.util';

/**
 * Fase INT-4. Lectura de dominio con Prisma mockeado — sin BD. Cubre:
 * listado paginado con filtros (alias de estatus → bost_*, búsqueda por
 * texto y numérica), detalle con líneas derivadas del raw ("sin dato" =
 * null, nunca el placeholder del ERP), control de acceso al `raw` y el
 * resumen para el dashboard.
 */

const PO_ROW = {
  id: 'row-1',
  doc_entry: 9000,
  doc_num: 6121,
  doc_date: new Date('2026-07-01T00:00:00Z'),
  doc_due_date: null,
  update_date_source: null,
  document_status: 'bost_Open',
  comments: null,
  card_code: 'P0000788',
  card_name: 'PROVEEDOR UNO',
  doc_total: '1335149.25', // Decimal llega como string en el mock
  subtotal: '1151007.97', // K6: sin IVA (suma de las líneas)
  currency: 'MXN',
  lines_total: 2,
  lines_classified: 0,
  ahorro_total: null,
  open_total: '667574.63',
  user_sign: 38,
  created_by_name: 'Comprador Uno',
  maximo_ponum: null,
  base_request_entries: [120],
  last_changed_at: null,
  last_seen_at: new Date(),
  raw: {
    DocEntry: 9000,
    DocCurrency: 'MXN',
    DocumentLines: [
      {
        LineNum: 0,
        ItemCode: 'A1',
        ItemDescription: 'Empaque',
        LineTotal: 100,
        GrossTotal: 116,
        Quantity: 10,
        RemainingOpenQuantity: 4,
        LineStatus: 'bost_Open',
        Currency: 'MXN',
        U_Clas_gts: 'SELECCIONAR',
        U_Imp_ahorro: null,
        U_Proc_Comp: 'SELECCIONAR',
      },
      {
        LineNum: 1,
        ItemCode: 'A2',
        U_Clas_gts: 'OPEX',
        U_Imp_ahorro: 50,
        U_Proc_Comp: 'Licitación',
      },
    ],
  },
};

function makeService() {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    sap_approval_requests: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    sap_purchase_orders: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn().mockResolvedValue([PO_ROW]),
      findFirst: jest.fn().mockResolvedValue(PO_ROW),
      groupBy: jest.fn().mockResolvedValue([
        { document_status: 'bost_Open', _count: { _all: 3 } },
        { document_status: 'bost_Close', _count: { _all: 7 } },
      ]),
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 10 },
        _sum: { doc_total: '5000.50', lines_total: 30, lines_classified: 4 },
      }),
    },
    sap_purchase_requests: {
      count: jest.fn().mockResolvedValue(0),
      // Solicitud base de PO_ROW (solicitante de la OC)
      findMany: jest
        .fn()
        .mockResolvedValue([
          { doc_entry: 120, requester_name: 'Erín VALVERDE', requester: 'u27' },
        ]),
      findFirst: jest.fn().mockResolvedValue(null),
      groupBy: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 0 },
        _sum: { doc_total: null, lines_total: null, lines_classified: null },
      }),
    },
    sap_sync_runs: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  // count de docs con ahorro (2a llamada a count en el summary)
  prisma.sap_purchase_orders.count.mockResolvedValue(2);

  const config = {
    // Forma REAL post-Joi: boolean (la validación convierte 'true' → true).
    get: jest.fn((key: string) => (key === 'SAP_SYNC_ENABLED' ? true : '')),
  };
  const aliases = {
    resolveMany: jest.fn().mockResolvedValue(new Map<string, string>()),
    displayName: jest.fn((_s: string, code: string | null) =>
      Promise.resolve(code),
    ),
    forProfiles: jest.fn().mockResolvedValue([]),
    byCode: jest.fn().mockResolvedValue(new Map()),
  };
  const service = new SapRecordsService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    aliases as unknown as ErpAliasesService,
  );
  return { service, prisma, aliases };
}

describe('SapRecordsService — listados', () => {
  it('lista con paginación estándar y Decimal → number', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.count.mockResolvedValueOnce(41);
    const result = await service.listPurchaseOrders({ page: 2, limit: 20 });
    expect(result.meta).toEqual({
      total: 41,
      page: 2,
      limit: 20,
      totalPages: 3,
      hasNext: true,
      hasPrev: true,
    });
    expect(result.data[0].doc_total).toBe(1335149.25);
    expect(result.data[0].ahorro_total).toBeNull();
    // Saldo y solicitante (Ingrid 2026-09-23): la OC no trae Requester en
    // SAP; sale de la solicitud base.
    expect(result.data[0].open_total).toBe(667574.63);
    expect(result.data[0].requester_names).toEqual(['Erín VALVERDE']);
    expect(result.data[0].created_by_name).toBe('Comprador Uno');
    const args = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { skip: number; select: Record<string, boolean> },
      ]
    )[0];
    expect(args.skip).toBe(20);
    expect(args.select.raw).toBeUndefined(); // el raw nunca viaja en listados
  });

  it('filtros: status alias → bost_*, rango de fechas y búsqueda texto/número', async () => {
    const { service, prisma } = makeService();
    await service.listPurchaseOrders({
      status: ['open', 'cancelled'],
      from: '2026-01-01',
      to: '2026-06-30',
      search: '6121',
    });
    const where = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { where: { AND: Array<Record<string, unknown>> } },
      ]
    )[0].where;
    // A6/A5: estatus derivado multi → OR de condiciones; 'open' excluye
    // canceladas (SAP las reporta como bost_Close + Cancelled=tYES)
    expect(where.AND[0]).toEqual({
      OR: [
        { document_status: 'bost_Open', NOT: { cancelled: true } },
        { cancelled: true },
      ],
    });
    expect(where.AND[1]).toEqual({
      doc_date: {
        gte: new Date('2026-01-01'),
        // G1: un `to` de solo fecha incluye el día completo (como Reportes)
        lte: new Date('2026-06-30T23:59:59.999Z'),
      },
    });
    // búsqueda numérica agrega doc_num/doc_entry además del texto
    const or = where.AND[2].OR as Array<Record<string, unknown>>;
    expect(or).toContainEqual({ doc_num: 6121 });
    expect(or).toContainEqual({ doc_entry: 6121 });
    expect(or).toContainEqual({
      card_name: { contains: '6121', mode: 'insensitive' },
    });
    expect(or).toContainEqual({
      created_by_name: { contains: '6121', mode: 'insensitive' },
    });
  });

  it('K7.4/H1: doc_num exacto → solo { doc_num }, sin OR contra doc_entry ni subcadenas (el link "OC en SAP" abría la 5429 con doc_entry 6337)', async () => {
    const { service, prisma } = makeService();
    await service.listPurchaseOrders({ doc_num: 6337 });
    const where = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ]
    )[0].where;
    expect(where).toEqual({ AND: [{}, { doc_num: 6337 }] });
    const text = JSON.stringify(where);
    expect(text).not.toContain('doc_entry');
    expect(text).not.toContain('contains');
    // el export usa el mismo filtro
    prisma.sap_purchase_orders.findMany.mockClear();
    await service.listAllForExport('purchase_orders', { doc_num: 6337 });
    expect(
      (
        prisma.sap_purchase_orders.findMany.mock.calls[0] as [
          { where: Record<string, unknown> },
        ]
      )[0].where,
    ).toEqual({ AND: [{}, { doc_num: 6337 }] });
    // con la búsqueda libre, el número sí compara contra doc_entry (no cambia)
    prisma.sap_purchase_orders.findMany.mockClear();
    await service.listPurchaseOrders({ search: '6337' });
    expect(
      JSON.stringify(
        (
          prisma.sap_purchase_orders.findMany.mock.calls[0] as [
            { where: Record<string, unknown> },
          ]
        )[0].where,
      ),
    ).toContain('"doc_entry":6337');
  });

  it('K7.4/H1: `doc_num` del query se valida (entero positivo de 32 bits; llega como texto)', async () => {
    const ok = plainToInstance(SapDocQueryDto, { doc_num: '6337' });
    expect(await validate(ok)).toEqual([]);
    expect(ok.doc_num).toBe(6337);
    for (const bad of ['0', '-1', 'abc', '63.5', '9999999999']) {
      const dto = plainToInstance(SapDocQueryDto, { doc_num: bad });
      const errors = await validate(dto);
      expect(errors.map((e) => e.property)).toEqual(['doc_num']);
    }
  });

  it('la búsqueda encuentra OC por el solicitante de su solicitud base', async () => {
    const { service, prisma } = makeService();
    await service.listPurchaseOrders({ search: 'valverde' });
    const where = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { where: { OR: Array<Record<string, unknown>> } },
      ]
    )[0].where;
    expect(where.OR).toContainEqual({
      base_request_entries: { hasSome: [120] },
    });
  });
});

describe('SapRecordsService — detalle', () => {
  it('deriva las líneas del raw con la normalización de UDF (placeholder → null)', async () => {
    const { service, prisma } = makeService();
    const detail = await service.getPurchaseOrder(9000, false);
    expect(detail.lines).toHaveLength(2);
    expect(detail.lines[0].clasGts).toBeNull(); // "SELECCIONAR" = sin dato
    expect(detail.lines[0].procComp).toBeNull();
    expect(detail.lines[1].clasGts).toBe('OPEX');
    expect(detail.lines[1].impAhorro).toBe(50);
    // Pendiente de la línea: bruto × cantidad abierta / cantidad
    expect(detail.lines[0].openTotal).toBe(46.4);
    expect(detail.lines[0].lineStatus).toBe('open');
    expect(detail.document.requester_names).toEqual(['Erín VALVERDE']);
    expect(detail.raw).toBeUndefined(); // no-admin: sin raw
    // La fuga clásica: el raw colado DENTRO de document vía spread del row.
    // El select explícito + destructuring lo impiden — pinzado aquí.
    expect(
      (detail.document as unknown as Record<string, unknown>).raw,
    ).toBeUndefined();
    const select = (
      prisma.sap_purchase_orders.findFirst.mock.calls[0] as [
        { select: Record<string, boolean> },
      ]
    )[0].select;
    expect(select.raw).toBe(true);
    expect(select.raw_hash).toBeUndefined(); // nunca se lee ni viaja
    expect(select.mapper_version).toBeUndefined();
  });

  it('incluye raw SOLO para admins (y solo al nivel superior); DocEntry inexistente → 404', async () => {
    const { service, prisma } = makeService();
    const detail = await service.getPurchaseOrder(9000, true);
    expect(detail.raw).toBeDefined();
    expect(
      (detail.document as unknown as Record<string, unknown>).raw,
    ).toBeUndefined();

    prisma.sap_purchase_orders.findFirst.mockResolvedValueOnce(null);
    await expect(service.getPurchaseOrder(1, false)).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('SapRecordsService — solicitante de OC creadas desde Maximo', () => {
  it('toma el REQUESTEDBY de la OC de Maximo (NumAtCard = PONUM)', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      { ...PO_ROW, base_request_entries: [], maximo_ponum: 'PO104910' },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      { ponum: 'PO104910', requested_by: 'JPEREZ' },
    ]);
    const result = await service.listPurchaseOrders({});
    expect(result.data[0].requester_names).toEqual([]);
    expect(result.data[0].maximo_requested_by).toBe('JPEREZ');
  });
});

describe('SapRecordsService — importes en la moneda del documento', () => {
  it('OC en USD: las líneas usan RowTotalFC/GrossTotalFC, no LineTotal (MXN)', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findFirst.mockResolvedValueOnce({
      ...PO_ROW,
      currency: 'USD',
      raw: {
        DocEntry: 5415,
        DocCurrency: 'USD',
        DocumentLines: [
          {
            LineNum: 0,
            LineTotal: 363388.35,
            RowTotalFC: 19500,
            GrossTotal: 421530.49,
            GrossTotalFC: 22620,
            Quantity: 19500,
            RemainingOpenQuantity: 4500,
            LineStatus: 'bost_Open',
            Currency: 'USD',
          },
        ],
      },
    });
    const detail = await service.getPurchaseOrder(5415, false);
    expect(detail.lines[0].lineTotal).toBe(19500);
    expect(detail.lines[0].currency).toBe('USD');
    expect(detail.lines[0].openTotal).toBe(5220);
  });
});

describe('SapRecordsService — resumen', () => {
  it('agrega por estatus DERIVADO y monto POR MONEDA en SQL; expone syncEnabled', async () => {
    const { service, prisma } = makeService();
    // Orden de las consultas de entitySummary (Promise.all): byStatus,
    // byCurrency, openByCurrency, agg, gestion — primero OC, luego PR.
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { document_status: 'bost_Open', cancelled: false, count: 3 },
        { document_status: 'bost_Close', cancelled: false, count: 5 },
        { document_status: 'bost_Close', cancelled: true, count: 2 },
      ])
      // K6: el monto de las OC trae el subtotal sin IVA y las OC sin él
      .mockResolvedValueOnce([
        {
          currency: 'MXN',
          total: '5000.50',
          count: 7,
          subtotal: '4000.43',
          sin_subtotal: 1,
        },
        {
          currency: 'USD',
          total: '100',
          count: 1,
          subtotal: '86.21',
          sin_subtotal: 0,
        },
      ])
      .mockResolvedValueOnce([{ currency: 'MXN', total: '1000', count: 3 }])
      .mockResolvedValueOnce([
        {
          total: 10,
          monto: '5100.50',
          lines_total: 30,
          lines_classified: 4,
          con_ahorro: 2,
        },
      ])
      .mockResolvedValueOnce([{ dias: '12.34' }])
      // purchase_requests: vacío
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          total: 0,
          monto: 0,
          lines_total: 0,
          lines_classified: 0,
          con_ahorro: 0,
        },
      ])
      .mockResolvedValueOnce([{ dias: null }]);
    const summary = await service.getSummary();
    expect(summary.syncEnabled).toBe(true);
    expect(summary.purchaseOrders.total).toBe(10);
    // cancelled=true manda sobre bost_Close → tercer estatus
    expect(summary.purchaseOrders.byStatus).toEqual([
      { status: 'close', count: 5 },
      { status: 'open', count: 3 },
      { status: 'cancelled', count: 2 },
    ]);
    // nunca se suma MXN con USD en una sola cifra; K6: con el subtotal
    expect(summary.purchaseOrders.montoPorMoneda).toEqual([
      {
        currency: 'MXN',
        total: 5000.5,
        count: 7,
        subtotal: 4000.43,
        sin_subtotal: 1,
      },
      {
        currency: 'USD',
        total: 100,
        count: 1,
        subtotal: 86.21,
        sin_subtotal: 0,
      },
    ]);
    expect(summary.purchaseOrders.montoBase).toBe(TABLERO_MONTO_BASE);
    // "por recibir" sin cambio: con IVA y sin subtotal
    expect(summary.purchaseOrders.abiertas).toEqual({
      count: 3,
      montoBase: 'con_iva',
      montoPorMoneda: [{ currency: 'MXN', total: 1000, count: 3 }],
    });
    expect(summary.purchaseOrders.linesTotal).toBe(30);
    expect(summary.purchaseOrders.linesClassified).toBe(4);
    expect(summary.purchaseOrders.docsConAhorro).toBe(2);
    expect(summary.purchaseOrders.diasPromedioGestion).toBe(12.3);
    // entidad vacía: ceros, listas vacías y días null (nunca 0)
    expect(summary.purchaseRequests.total).toBe(0);
    expect(summary.purchaseRequests.byStatus).toEqual([]);
    expect(summary.purchaseRequests.diasPromedioGestion).toBeNull();
    expect(summary.approvalRequests).toEqual({ total: 0, pending: 0 });
    expect(summary.lastSync.purchase_orders).toBeNull();
    // K6: las solicitudes ya son sin IVA y no traen subtotal
    expect(summary.purchaseRequests.montoBase).toBe('sin_iva');

    const texts = (
      prisma.$queryRaw.mock.calls as unknown as Array<[{ sql: string }]>
    ).map(([q]) => q.sql.replace(/\s+/g, ' '));
    const poCurrency = texts.filter(
      (t) =>
        t.includes('FROM sap_purchase_orders WHERE cancelled') &&
        t.includes('GROUP BY currency'),
    );
    expect(poCurrency).toHaveLength(1);
    expect(poCurrency[0]).toContain(
      'coalesce(sum(sap_purchase_orders.subtotal), 0) AS subtotal',
    );
    const prCurrency = texts.filter(
      (t) =>
        t.includes('FROM sap_purchase_requests WHERE cancelled') &&
        t.includes('GROUP BY currency'),
    );
    expect(prCurrency).toHaveLength(1);
    expect(prCurrency[0]).toContain('sum(doc_total)');
    expect(prCurrency[0]).not.toContain('subtotal');
  });
});

describe('SapRecordsService — subtotal sin IVA de las OC (K6)', () => {
  it('el listado y el detalle traen el subtotal (Decimal → number; null = no disponible)', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      PO_ROW,
      { ...PO_ROW, id: 'row-2', doc_entry: 9001, subtotal: null },
    ]);
    const result = await service.listPurchaseOrders({});
    expect(result.data.map((r) => r.subtotal)).toEqual([1151007.97, null]);
    const args = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { select: Record<string, boolean> },
      ]
    )[0];
    expect(args.select.subtotal).toBe(true);
    const detail = await service.getPurchaseOrder(9000, false);
    expect(detail.document.subtotal).toBe(1151007.97);
    expect(detail.document.doc_total).toBe(1335149.25);
  });

  it('columna filtrable numérica `subtotal` (vacías = sin subtotal)', async () => {
    const { service, prisma } = makeService();
    const rows = [
      PO_ROW,
      { ...PO_ROW, id: 'row-2', doc_entry: 9001, subtotal: '100' },
      { ...PO_ROW, id: 'row-3', doc_entry: 9002, subtotal: null },
    ];
    prisma.sap_purchase_orders.findMany.mockResolvedValue(rows);
    await expect(
      service.purchaseOrderFacets({ column: 'subtotal' }),
    ).resolves.toMatchObject({
      type: 'number',
      min: 100,
      max: 1151007.97,
      empty: 1,
    });
    const filtered = await service.listPurchaseOrders({
      filters: JSON.stringify({ subtotal: { empty: true } }),
    });
    expect(filtered.data.map((r) => r.doc_entry)).toEqual([9002]);
  });

  it('export: "Subtotal (sin IVA)" justo después de "Monto" (que no se renombra); sin subtotal → "No disponible"', async () => {
    const headers = SAP_PO_EXPORT_COLUMNS.map((c) => c.header);
    expect(headers[headers.indexOf('Monto') + 1]).toBe('Subtotal (sin IVA)');
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      PO_ROW,
      { ...PO_ROW, id: 'row-2', doc_entry: 9001, subtotal: null },
    ]);
    const { rows } = await service.listAllForExport('purchase_orders', {});
    const column = SAP_PO_EXPORT_COLUMNS.find(
      (c) => c.header === 'Subtotal (sin IVA)',
    )!;
    expect(column.kind).toBe('money');
    const values = rows.map((r) =>
      column.value(r as Parameters<typeof column.value>[0]),
    );
    expect(values).toEqual([1151007.97, NO_DISPONIBLE]);
  });
});

describe('SapRecordsService — comprador y filtro tipo Excel (E1/E4)', () => {
  it('E4: sin OC de Maximo el comprador es quien capturó (SAP no trae comprador)', async () => {
    const { service } = makeService();
    const result = await service.listPurchaseOrders({});
    expect(result.data[0]).toMatchObject({
      buyer_name: 'Comprador Uno',
      buyer_kind: 'capturo',
    });
  });

  it('E4: la OC migrada toma el PURCHASEAGENT de Maximo (alias > nombre)', async () => {
    const { service, prisma, aliases } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      { ...PO_ROW, maximo_ponum: 'PO104910' },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        ponum: 'PO104910',
        requested_by: 'JPEREZ',
        purchase_agent: 'VMM3',
        purchase_agent_name: 'Victor M.',
      },
    ]);
    aliases.resolveMany.mockResolvedValueOnce(
      new Map([['VMM3', 'Víctor Martínez']]),
    );
    const result = await service.listPurchaseOrders({});
    expect(result.data[0]).toMatchObject({
      buyer_name: 'Víctor Martínez',
      buyer_kind: 'comprador',
      maximo_po_exists: true,
    });
  });

  it('E4: migrada que existe en Maximo sin comprador → sin comprador (no el usuario de la integración)', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      { ...PO_ROW, maximo_ponum: 'PO104911', created_by_name: 'INTEGRACION' },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        ponum: 'PO104911',
        requested_by: null,
        purchase_agent: null,
        purchase_agent_name: null,
      },
    ]);
    const result = await service.listPurchaseOrders({});
    expect(result.data[0]).toMatchObject({
      buyer_name: null,
      buyer_kind: null,
    });
  });

  it('E1: con filtros por columna filtra sobre la vista completa y pagina en memoria', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      PO_ROW,
      {
        ...PO_ROW,
        id: 'row-2',
        doc_entry: 9001,
        card_name: 'OTRO',
        created_by_name: 'Otra',
      },
      {
        ...PO_ROW,
        id: 'row-3',
        doc_entry: 9002,
        card_name: 'TERCERO',
        open_total: null,
      },
    ]);
    const result = await service.listPurchaseOrders({
      filters: JSON.stringify({
        proveedor: { in: ['PROVEEDOR UNO', 'OTRO'] },
        comprador: { nin: ['Capturó: Otra'] },
      }),
      limit: 10,
    });
    expect(result.meta.total).toBe(1);
    expect(result.data.map((r) => r.doc_entry)).toEqual([9000]);
    // sin skip/take de página: se cargó la vista completa (tope del export)
    const args = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { skip?: number; take: number },
      ]
    )[0];
    expect(args.skip).toBeUndefined();
    expect(args.take).toBe(20_001);
    expect(prisma.sap_purchase_orders.count).not.toHaveBeenCalled();
  });

  it('E1: facetas de proveedor y rango de saldo; export con el mismo filtro', async () => {
    const { service, prisma } = makeService();
    const rows = [
      PO_ROW,
      { ...PO_ROW, id: 'row-2', doc_entry: 9001, card_name: 'OTRO' },
      {
        ...PO_ROW,
        id: 'row-3',
        doc_entry: 9002,
        card_name: 'OTRO',
        open_total: null,
      },
    ];
    prisma.sap_purchase_orders.findMany.mockResolvedValue(rows);
    await expect(
      service.purchaseOrderFacets({ column: 'proveedor' }),
    ).resolves.toMatchObject({
      type: 'text',
      values: [
        { value: 'OTRO', count: 2 },
        { value: 'PROVEEDOR UNO', count: 1 },
      ],
    });
    await expect(
      service.purchaseOrderFacets({ column: 'saldo' }),
    ).resolves.toMatchObject({
      type: 'number',
      min: 667574.63,
      max: 667574.63,
      empty: 1,
    });
    const exported = await service.listAllForExport('purchase_orders', {
      filters: JSON.stringify({ saldo: { empty: true } }),
    });
    expect(exported.rows.map((r) => r.doc_entry)).toEqual([9002]);
  });
});

describe('SapRecordsService — comprador de respaldo de Maximo (F1)', () => {
  it('migrada sin PURCHASEAGENT: "Capturó" es quien la creó en Maximo, no la integración', async () => {
    const { service, prisma, aliases } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      { ...PO_ROW, maximo_ponum: 'PO104912', created_by_name: 'INTEGRACION' },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        ponum: 'PO104912',
        requested_by: null,
        purchase_agent: null,
        purchase_agent_name: null,
        created_by: 'AMONDRAG',
      },
    ]);
    aliases.resolveMany.mockResolvedValueOnce(
      new Map([['AMONDRAG', 'Ana Aurora Mondragón']]),
    );
    const result = await service.listPurchaseOrders({});
    expect(result.data[0]).toMatchObject({
      buyer_name: 'Ana Aurora Mondragón',
      buyer_kind: 'capturo',
    });
  });
});

describe('SapRecordsService — descripción de la OC (pedido de Ingrid, 2026-12-01)', () => {
  type RawCall = [{ sql: string; values: unknown[] }];
  const rawCalls = (prisma: ReturnType<typeof makeService>['prisma']) =>
    prisma.$queryRaw.mock.calls as unknown as RawCall[];

  it('capturada en SAP: sus Comentarios sin «Basado en Solicitud de compra N.», sin leer el raw', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      {
        ...PO_ROW,
        comments: 'RENOVACION DE EQUIPOS Basado en Solicitud de compra 77.',
      },
    ]);
    const result = await service.listPurchaseOrders({});
    expect(result.data[0]).toMatchObject({
      description: 'RENOVACION DE EQUIPOS',
      description_source: 'comentarios',
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('migrada: la de su PO de Maximo, en la misma consulta del comprador', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      { ...PO_ROW, maximo_ponum: 'PO104910' },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        ponum: 'PO104910',
        requested_by: null,
        purchase_agent: null,
        purchase_agent_name: null,
        created_by: null,
        description: 'Bomba centrífuga para PTAR',
      },
    ]);
    const result = await service.listPurchaseOrders({});
    expect(result.data[0]).toMatchObject({
      description: 'Bomba centrífuga para PTAR',
      description_source: 'maximo',
    });
    expect(rawCalls(prisma)).toHaveLength(1);
  });

  it('sin texto propio («PO104954 - No Migro»): la primera línea, leída del raw solo para esa OC', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValueOnce([
      { ...PO_ROW, comments: 'PO104954 - No Migro' },
      {
        ...PO_ROW,
        id: 'row-2',
        doc_entry: 9001,
        comments: 'Servicio de limpieza Basado en Solicitud de compra 5.',
      },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      { doc_entry: 9000, description: 'Empaque' },
    ]);
    const result = await service.listPurchaseOrders({});
    expect(
      result.data.map((r) => [r.description, r.description_source]),
    ).toEqual([
      ['Empaque', 'linea'],
      ['Servicio de limpieza', 'comentarios'],
    ]);
    const [[query]] = rawCalls(prisma);
    expect(query.sql).toContain("'ItemDescription'");
    expect(query.sql).toContain('WITH ORDINALITY');
    expect(query.values).toEqual([9000]);
  });

  it('la búsqueda también encuentra por la descripción: Comentarios, primera línea y la PO de Maximo', async () => {
    const { service, prisma } = makeService();
    prisma.$queryRaw.mockResolvedValueOnce([{ doc_entry: 9100 }]);
    await service.listPurchaseOrders({ search: 'bomba' });
    const [[query]] = rawCalls(prisma);
    expect(query.sql).toContain('s.comments ILIKE');
    expect(query.sql).toContain('{DocumentLines,0,ItemDescription}');
    expect(query.sql).toContain('m.description ILIKE');
    expect(query.values).toEqual(['%bomba%', '%bomba%', '%bomba%']);
    const where = (
      prisma.sap_purchase_orders.findMany.mock.calls[0] as [
        { where: { OR: Array<Record<string, unknown>> } },
      ]
    )[0].where;
    expect(where.OR).toContainEqual({ doc_entry: { in: [9100] } });
  });

  it('columna filtrable «descripcion» y «Descripción» en el Excel, junto al número', async () => {
    const { service, prisma } = makeService();
    prisma.sap_purchase_orders.findMany.mockResolvedValue([
      { ...PO_ROW, comments: 'Material para almacén' },
      {
        ...PO_ROW,
        id: 'row-2',
        doc_entry: 9001,
        comments: 'Servicio de limpieza',
      },
    ]);
    const result = await service.listPurchaseOrders({
      filters: JSON.stringify({
        descripcion: { in: ['Servicio de limpieza'] },
      }),
    });
    expect(result.data.map((r) => r.doc_entry)).toEqual([9001]);
    expect(SAP_PO_EXPORT_COLUMNS.slice(0, 2).map((c) => c.header)).toEqual([
      'Número',
      'Descripción',
    ]);
    const exported = await service.listAllForExport('purchase_orders', {});
    const descripcion = SAP_PO_EXPORT_COLUMNS[1];
    expect(
      exported.rows.map((r) => descripcion.value(r as SapPurchaseOrderRow)),
    ).toEqual(['Material para almacén', 'Servicio de limpieza']);
  });
});

describe('SapRecordsService — cola de un aprobador (G5, 2026-09-28)', () => {
  const DAY = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * DAY);
  const approval = (overrides: Record<string, unknown>) => ({
    id: 'a',
    code: 1,
    approval_template_id: null,
    template_name: null,
    object_type: '22',
    is_draft: false,
    draft_entry: null,
    object_entry: null,
    status: 'arsPending',
    remarks: null,
    current_stage: 2,
    current_stage_name: 'Dirección',
    originator_id: null,
    originator_name: null,
    creation_date: ago(20),
    doc_num: 100,
    doc_date: null,
    doc_total: '1000',
    currency: 'MXN',
    card_name: null,
    requester_name: null,
    approvers: [],
    last_changed_at: null,
    last_seen_at: new Date(),
    ...overrides,
  });

  it('pendientes de su etapa actual, con los días que llevan con él (desde que le llegó)', async () => {
    const { service, prisma } = makeService();
    prisma.sap_approval_requests.findMany.mockResolvedValue([
      approval({
        id: 'a',
        code: 1,
        approvers: [
          {
            stage_code: 1,
            user_name: 'Jefe',
            status: 'ardApproved',
            update_date: ago(6.5).toISOString(),
          },
          {
            stage_code: 2,
            user_name: 'David',
            status: 'ardPending',
            update_date: null,
          },
        ],
      }),
      // su línea es de una etapa futura: todavía no le llega
      approval({
        id: 'b',
        code: 2,
        current_stage: 1,
        approvers: [
          {
            stage_code: 1,
            user_name: 'Jefe',
            status: 'ardPending',
            update_date: null,
          },
          {
            stage_code: 2,
            user_name: 'David',
            status: 'ardPending',
            update_date: null,
          },
        ],
      }),
    ]);
    const result = await service.listApprovalRequests({
      approver: 'David',
      status: 'pending',
    });
    expect(result.meta.total).toBe(1);
    expect(result.data[0]).toMatchObject({ code: 1, days_with_approver: 6 });
    // el filtro por línea va a la BD (JSON contiene su línea pendiente)
    const args = prisma.sap_approval_requests.findMany.mock
      .calls[0] as unknown as [{ where: { approvers: unknown } }];
    expect(args[0].where.approvers).toEqual({
      array_contains: [{ user_name: 'David', status: 'ardPending' }],
    });
  });
});
