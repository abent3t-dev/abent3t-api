/**
 * Pedido de Ingrid (2026-12-01) — Verificación en prod de la descripción de
 * las OC de SAP (Órdenes SAP). SOLO LECTURA: únicamente SELECT.
 *
 * Se corre dentro del contenedor del api, después del pull y el rebuild:
 *   docker compose -f docker-compose.prod.yml exec -T api node scripts/verify-descripcion-sap.js
 * Si el contenedor no trae scripts/, se pega como heredoc (igual que
 * verify-o2.js). Usa la misma regla que la plataforma (el `dist`).
 *
 * Apartados: 1) de dónde sale la descripción de las OC de 2026 (en prod las
 * migradas deben salir de su PO de Maximo) · 2) hallazgo aparte del 1-dic:
 * las OC de SAP de PO que «no migraron» (la PO solo viene en los
 * Comentarios). El apartado 2 solo mide; la regla D1 no cambia.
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
  .find((d) => fs.existsSync(d + '/sap-records/sap-po-description.js'));
if (!DIST) {
  console.log('<<< el dist no trae sap-records/sap-po-description.js: falta el pull y el rebuild del api');
  process.exit(1);
}
const { sapPoDescription } = require(DIST + '/sap-records/sap-po-description.js');

const q = (prisma, sql) => prisma.$queryRaw(sql);

(async () => {
  const prisma = new PrismaClient();
  try {
    // 1) La descripción de las OC de 2026, con la regla de la plataforma
    const filas = await q(prisma, Prisma.sql`
      SELECT s.doc_num, s.comments, s.maximo_ponum,
             (SELECT m.description FROM maximo_purchase_orders m
               WHERE m.ponum = s.maximo_ponum
               ORDER BY coalesce(m.revisionnum, 0) DESC LIMIT 1) AS maximo,
             (SELECT l.value ->> 'ItemDescription'
                FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(s.raw -> 'DocumentLines') = 'array'
                            THEN s.raw -> 'DocumentLines' ELSE '[]'::jsonb END)
                     WITH ORDINALITY AS l(value, ord)
               WHERE btrim(coalesce(l.value ->> 'ItemDescription', '')) <> ''
               ORDER BY l.ord LIMIT 1) AS primera
      FROM sap_purchase_orders s
      WHERE s.doc_date >= '2026-01-01' AND s.doc_date < '2027-01-01'
      ORDER BY s.doc_num DESC`);
    const conteo = {};
    const ejemplos = {};
    for (const f of filas) {
      const d = sapPoDescription({ maximoDescription: f.maximo, comments: f.comments, firstLine: f.primera });
      const clave = `${f.maximo_ponum ? 'migrada' : 'capturada en SAP'} → ${d.source || 'SIN DESCRIPCIÓN'}`;
      conteo[clave] = (conteo[clave] || 0) + 1;
      (ejemplos[clave] = ejemplos[clave] || []).length < 2 &&
        ejemplos[clave].push(`${f.doc_num}: ${String(d.description).slice(0, 80)}`);
    }
    console.log(`== 1) Descripción de las ${filas.length} OC de SAP de 2026 (dev el 1-dic: 404 de Comentarios y 91 de la primera línea en las capturadas en SAP; dev no tiene las PO de Maximo):`);
    console.table(Object.entries(conteo).sort().map(([fuente, oc]) => ({ fuente, oc, ejemplos: ejemplos[fuente].join(' | ') })));
    const sinDescripcion = Object.entries(conteo).filter(([k]) => k.endsWith('SIN DESCRIPCIÓN')).reduce((s, [, n]) => s + n, 0);
    const migradasSinMaximo = conteo['migrada → linea'] || 0;
    console.log(sinDescripcion === 0 ? 'Todas traen descripción (bien).' : `<<< ${sinDescripcion} sin descripción`);
    console.log(`Migradas que no salen de su PO de Maximo (la PO no está en Maximo o no trae descripción): ${migradasSinMaximo}`);

    // 2) Hallazgo aparte (solo mide; D1 no cambia): OC capturadas en SAP con
    // una PO en los Comentarios, cruzadas con la PO vigente en Maximo
    console.log('\n== 2) OC de SAP con una PO en los Comentarios (sin NumAtCard): ¿la PO sigue viva en Maximo? Solo mide; D1 no cambia.');
    console.table(await q(prisma, Prisma.sql`
      WITH ref AS (
        SELECT s.doc_date, s.doc_total, s.currency, (s.cancelled IS TRUE) AS cancelada,
               'PO' || (regexp_match(s.comments, 'PO\\s*-?\\s*(\\d{6})', 'i'))[1] AS ponum,
               s.comments ~* 'm[ij]gr' AS dice_no_migro
        FROM sap_purchase_orders s
        WHERE s.maximo_ponum IS NULL AND s.comments ~* 'PO\\s*-?\\s*\\d{6}'
      ),
      vigente AS (
        SELECT DISTINCT ON (ponum) ponum, status, total_cost, currency
        FROM maximo_purchase_orders
        ORDER BY ponum, coalesce(revisionnum, 0) DESC
      )
      SELECT extract(year FROM r.doc_date)::int AS anio,
             count(*)::int AS oc_sap,
             count(*) FILTER (WHERE r.dice_no_migro)::int AS dicen_no_migro,
             count(*) FILTER (WHERE r.cancelada)::int AS canceladas_en_sap,
             count(*) FILTER (WHERE r.currency IS DISTINCT FROM 'MXN')::int AS en_otra_moneda,
             round(coalesce(sum(r.doc_total) FILTER (WHERE r.currency = 'MXN' AND NOT r.cancelada), 0) / 1e6, 2)::float8 AS sap_mxn_millones,
             count(v.ponum)::int AS po_en_maximo,
             count(v.ponum) FILTER (WHERE coalesce(v.status, '') NOT IN ('CAN', 'CANCEL'))::int AS po_viva_en_maximo,
             round(coalesce(sum(r.doc_total) FILTER (WHERE r.currency = 'MXN' AND NOT r.cancelada
                   AND v.ponum IS NOT NULL AND coalesce(v.status, '') NOT IN ('CAN', 'CANCEL')), 0) / 1e6, 2)::float8 AS sap_mxn_millones_con_po_viva,
             round(coalesce(sum(v.total_cost) FILTER (WHERE v.currency = 'MXN' AND NOT r.cancelada
                   AND coalesce(v.status, '') NOT IN ('CAN', 'CANCEL')), 0) / 1e6, 2)::float8 AS maximo_mxn_millones_de_esas_po
      FROM ref r LEFT JOIN vigente v ON v.ponum = r.ponum
      GROUP BY 1 ORDER BY 1`));
    console.log('2026, estatus en Maximo de las PO de esos Comentarios:');
    console.table(await q(prisma, Prisma.sql`
      WITH ref AS (
        SELECT 'PO' || (regexp_match(s.comments, 'PO\\s*-?\\s*(\\d{6})', 'i'))[1] AS ponum
        FROM sap_purchase_orders s
        WHERE s.maximo_ponum IS NULL AND s.comments ~* 'PO\\s*-?\\s*\\d{6}'
          AND s.doc_date >= '2026-01-01' AND s.doc_date < '2027-01-01'
          AND s.cancelled IS DISTINCT FROM true
      )
      SELECT coalesce(v.status, '(no existe en Maximo)') AS estatus_maximo, count(*)::int AS oc_sap
      FROM ref r
      LEFT JOIN (SELECT DISTINCT ON (ponum) ponum, status FROM maximo_purchase_orders
                 ORDER BY ponum, coalesce(revisionnum, 0) DESC) v ON v.ponum = r.ponum
      GROUP BY 1 ORDER BY 2 DESC`));
    console.log('Si hay PO vivas en Maximo, su monto cuenta dos veces con «Ambos» (tablero, Reportes y Expeditación). Lo decide Alex; la regla D1 no se toca aquí.');
    console.log('\nListo.');
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error('ERROR:', e.message);
  process.exitCode = 1;
});
