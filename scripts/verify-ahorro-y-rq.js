/**
 * Ajustes de la reunión con Ingrid del 16-dic — verificación en prod. SOLO
 * LECTURA: únicamente SELECT.
 *
 * Se corre dentro del contenedor del api, después del pull y el rebuild:
 *   docker compose -f docker-compose.prod.yml exec -T api node scripts/verify-ahorro-y-rq.js
 * Si el contenedor no trae scripts/, se pega como heredoc (igual que
 * verify-o2.js). Usa el `dist`: el mismo servicio de Órdenes y la misma
 * consulta de las RQ que la plataforma.
 *
 * Apartados: 1) monto adjudicado y ahorro por persona en 2026 (la gráfica de
 * Órdenes), con las sumas contra las tarjetas · 2) las OC con ahorro mayor
 * que el 50% de la OC (para explicárselo a Ingrid) · 3) la RQ junto a la PR
 * en Solicitudes de Maximo: si AB_COTIZACIONES trae PRNUM, cuántas PR de
 * 2026 quedan sin RQ y por qué, y cuánto cubre cada fuente de la RQ.
 */
try {
  require('dotenv').config();
} catch {
  /* en el contenedor las variables ya están */
}
const fs = require('fs');
const { PrismaClient, Prisma } = require('@prisma/client');

const DIST = [process.cwd(), '/app']
  .map((d) => d + '/dist')
  .find((d) => fs.existsSync(d + '/common/sql/erp-views.sql.js'));
const views = DIST ? require(DIST + '/common/sql/erp-views.sql.js') : {};

const ANIO = 2026;
const DESDE = new Date(Date.UTC(ANIO, 0, 1));
const HASTA = new Date(Date.UTC(ANIO + 1, 0, 1));
const r2 = (n) => Math.round(n * 100) / 100;
const pesos = (n) => (n === null || n === undefined ? null : Math.round(n));
const pct = (parte, total) => (total > 0 ? `${r2((parte / total) * 100)}%` : '—');
const mxn = (lista) => (lista || []).find((m) => m.currency === 'MXN');
const ETIQUETA = { sin_comprador: 'Sin comprador identificado', contrato: 'OC de contrato' };

async function medir(prisma, { imprimir = true } = {}) {
  const log = imprimir ? console.log : () => {};
  const tabla = imprimir ? console.table : () => {};
  const { PurchaseDashboardService } = require(DIST + '/purchase-dashboard/purchase-dashboard.service.js');
  const { ErpAliasesService } = require(DIST + '/erp-aliases/erp-aliases.service.js');
  const aliases = new ErpAliasesService(prisma);
  const config = { get: (k) => process.env[k] };

  // 1) La gráfica de Órdenes: el mismo servicio que la pantalla
  const kpis = await new PurchaseDashboardService(prisma, config, aliases).getOrdersKpis(ANIO);
  const personas = kpis.compradores.map((c) => {
    const adj = mxn(c.adjudicado);
    const ah = mxn(c.ahorro.por_moneda);
    return {
      comprador: c.grupo === 'persona' ? c.comprador : ETIQUETA[c.grupo] || c.comprador,
      oc: c.documentos,
      adjudicado_mxn_sin_iva: pesos(adj ? adj.total : 0),
      ahorro_mxn: pesos(ah ? ah.total : 0),
      ahorro_sobre_adjudicado: pct(ah ? ah.total : 0, adj ? adj.total : 0),
      otras_monedas: [...c.adjudicado, ...c.ahorro.por_moneda].filter((m) => m.currency !== 'MXN').length > 0 ? 'sí' : '',
    };
  });
  const sumaAdj = personas.reduce((s, p) => s + p.adjudicado_mxn_sin_iva, 0);
  const sumaAh = personas.reduce((s, p) => s + p.ahorro_mxn, 0);
  const totalAdj = pesos(mxn(kpis.adjudicado.por_moneda) ? mxn(kpis.adjudicado.por_moneda).total : 0);
  const totalAh = pesos(mxn(kpis.ahorro.por_moneda) ? mxn(kpis.ahorro.por_moneda).total : 0);
  log(`== 1) Órdenes ${ANIO}: monto adjudicado (sin IVA) y ahorro por persona, en MXN (la gráfica, de mayor a menor adjudicado):`);
  tabla(personas);
  log(`Suma de las barras: adjudicado ${sumaAdj} (Órdenes sin IVA: ${totalAdj}) · ahorro ${sumaAh} (Ahorro acumulado: ${totalAh}) → ${
    Math.abs(sumaAdj - totalAdj) <= personas.length && Math.abs(sumaAh - totalAh) <= personas.length ? 'cuadran' : '<<< NO CUADRAN'
  }`);

  // 2) OC con ahorro mayor que el 50% de la OC (sin IVA, la base de la gráfica)
  const grandes = await prisma.$queryRaw(Prisma.sql`
    SELECT 'SAP' AS sistema, po.doc_num::text AS oc, po.doc_date AS fecha, po.currency AS moneda,
           po.subtotal::float8 AS sin_iva, po.doc_total::float8 AS con_iva, po.ahorro_total::float8 AS ahorro,
           po.created_by_name AS comprador, NULL::text AS codigo
    FROM sap_purchase_orders po
    WHERE po.cancelled IS DISTINCT FROM true AND po.ahorro_total > 0
      AND po.doc_date >= ${DESDE} AND po.doc_date < ${HASTA}
      ${views.andSapPoCountedOnce('po')}
      AND (po.subtotal IS NULL OR po.ahorro_total > po.subtotal * 0.5)
    UNION ALL
    SELECT 'Maximo', c.ponum, c.created_at_source, c.currency,
           c.subtotal::float8, c.total_cost::float8, c.ab_ahorro::float8,
           NULL, coalesce(rq.rq_enter_by, rq.rq_buyer, c.purchase_agent, c.created_by)
    FROM (${views.CURRENT_MAXIMO_POS}) c ${views.maximoRqBuyerJoin('c')}
    WHERE coalesce(c.status, '') NOT IN ('CAN', 'CANCEL') AND c.ab_ahorro > 0
      AND c.created_at_source >= ${DESDE} AND c.created_at_source < ${HASTA}
      AND (c.subtotal IS NULL OR c.ab_ahorro > c.subtotal * 0.5)
    ORDER BY 7 DESC`);
  const nombres = await aliases.resolveMany('maximo', grandes.map((g) => g.codigo));
  log(`\n== 2) OC de ${ANIO} con ahorro mayor que el 50% de la OC (sin IVA): ${grandes.length}. «Sin IVA + ahorro» redondo sugiere ahorro contra presupuesto:`);
  tabla(
    grandes.map((g) => ({
      sistema: g.sistema,
      oc: g.oc,
      fecha: g.fecha ? new Date(g.fecha).toISOString().slice(0, 10) : null,
      moneda: g.moneda,
      sin_iva: pesos(g.sin_iva),
      ahorro: pesos(g.ahorro),
      ahorro_sobre_oc: g.sin_iva ? pct(g.ahorro, g.sin_iva) : 'sin subtotal',
      sin_iva_mas_ahorro: g.sin_iva === null ? null : pesos(g.sin_iva + g.ahorro),
      comprador: g.comprador || (g.codigo ? `${nombres.get(g.codigo) || g.codigo} (${g.codigo})` : '—'),
    })),
  );

  // 3) La RQ junto a la PR
  const [conPrnum] = await prisma.$queryRaw(Prisma.sql`
    SELECT count(*)::int AS rq, count(*) FILTER (WHERE raw::text LIKE '%"PRNUM"%')::int AS con_prnum,
           count(*) FILTER (WHERE raw::text LIKE '%"PRLINENUM"%')::int AS con_prlinenum
    FROM maximo_rfqs WHERE superseded_at IS NULL`);
  log(`\n== 3) La RQ junto a la PR. AB_COTIZACIONES: ${conPrnum.rq} RQ; con PRNUM en el raw: ${conPrnum.con_prnum}; con PRLINENUM: ${conPrnum.con_prlinenum}.`);
  log(conPrnum.con_prnum > 0
    ? '   <<< AB_COTIZACIONES SÍ trae PRNUM en algunas RQ: avisar al chat de compras para usarlo (hoy la liga es por la OC).'
    : '   No trae PRNUM: la liga es PR → OC (POLINE.PRNUM) → RQ (RFQLINE.PONUM). Para las PR con RQ y sin OC haría falta RFQLINE.PRNUM de CIISA.');
  const prs = await prisma.$queryRaw(Prisma.sql`
    SELECT c.prnum, c.pr_status,
           EXISTS (SELECT 1 FROM (${views.CURRENT_MAXIMO_POS}) p WHERE p.pr_nums @> ARRAY[c.prnum]::text[]) AS con_oc
    FROM (${views.CURRENT_MAXIMO_PRS}) c
    WHERE c.pr_issue_date >= ${DESDE} AND c.pr_issue_date < ${HASTA}`);
  const ligas = prs.length
    ? await prisma.$queryRaw(views.maximoPrRqsSql(prs.map((p) => p.prnum)))
    : [];
  const rqDe = new Map(ligas.map((l) => [l.prnum, l.rq_nums]));
  const resumen = {};
  for (const p of prs) {
    const k = rqDe.has(p.prnum)
      ? rqDe.get(p.prnum).length > 1
        ? 'con varias RQ'
        : 'con RQ'
      : p.con_oc
        ? 'sin RQ: tiene OC pero ninguna RQ trae su PONUM'
        : `sin RQ: todavía sin OC (${p.pr_status || 'sin estatus'})`;
    resumen[k] = (resumen[k] || 0) + 1;
  }
  log(`PR de ${ANIO} en Solicitudes de Maximo: ${prs.length}. Las «sin RQ: todavía sin OC» en APPR son las que pueden tener RQ en curso y salen vacías por falta de RFQLINE.PRNUM:`);
  tabla(Object.entries(resumen).sort((a, b) => b[1] - a[1]).map(([como_sale, pr]) => ({ como_sale, pr })));
  const [rqSinOc] = await prisma.$queryRaw(Prisma.sql`
    SELECT count(*)::int AS rq
    FROM maximo_rfqs
    WHERE superseded_at IS NULL AND cardinality(po_nums) = 0
      AND coalesce(status, '') NOT IN ('CLOSE', 'CANCEL', 'CAN')
      AND enter_date >= ${DESDE} AND enter_date < ${HASTA}`);
  log(`RQ de ${ANIO} en curso (INPRG/SENT/WREV) sin ninguna OC en sus líneas: ${rqSinOc.rq}. Cada una es de alguna PR que hoy sale sin RQ.`);
  log('Ejemplos de PR con RQ:', ligas.slice(0, 5).map((l) => `${l.prnum} → ${l.rq_nums.join(', ')}`).join(' · ') || '(ninguna)');

  // las dos fuentes de la RQ de una OC: RFQSTATUS de AB_COMPRAS contra RFQLINE.PONUM de AB_COTIZACIONES
  const [fuentes] = await prisma.$queryRaw(Prisma.sql`
    WITH oc AS (
      SELECT c.ponum, rq.rq_num AS por_compras,
             EXISTS (SELECT 1 FROM maximo_rfqs q WHERE q.superseded_at IS NULL
                       AND q.po_nums @> ARRAY[c.ponum]::text[]) AS por_cotizaciones
      FROM (${views.CURRENT_MAXIMO_POS}) c ${views.maximoRqBuyerJoin('c')}
      WHERE c.created_at_source >= ${DESDE} AND c.created_at_source < ${HASTA}
        AND cardinality(c.pr_nums) > 0)
    SELECT count(*)::int AS oc,
           count(*) FILTER (WHERE por_compras IS NOT NULL AND por_cotizaciones)::int AS en_las_dos,
           count(*) FILTER (WHERE por_compras IS NOT NULL AND NOT por_cotizaciones)::int AS solo_ab_compras,
           count(*) FILTER (WHERE por_compras IS NULL AND por_cotizaciones)::int AS solo_ab_cotizaciones,
           count(*) FILTER (WHERE por_compras IS NULL AND NOT por_cotizaciones)::int AS en_ninguna
    FROM oc`);
  log(`OC de ${ANIO} con PR, por fuente de su RQ (la plataforma usa AB_COTIZACIONES; si «solo_ab_compras» es grande, conviene sumar esa fuente):`);
  tabla([fuentes]);
  log('\nListo.');
  return { personas, sumaAdj, totalAdj, sumaAh, totalAh, grandes: grandes.length, conPrnum, resumen, rqSinOc: rqSinOc.rq, fuentes };
}

module.exports = { medir };

if (!process.env.VERIFY_SIN_CORRER) {
  if (!DIST || typeof views.maximoPrRqsSql !== 'function') {
    console.log('<<< el dist no trae maximoPrRqsSql: falta el pull y el rebuild del api');
    process.exitCode = 1;
  } else {
    const prisma = new PrismaClient();
    medir(prisma)
      .catch((e) => {
        console.error('ERROR:', e.message);
        process.exitCode = 1;
      })
      .finally(() => prisma.$disconnect());
  }
}
