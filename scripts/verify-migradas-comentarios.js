/**
 * 2026-12-01 (decisión de Alex) — OC de SAP de PO que «no migraron»: el
 * mapper de SAP 1.4.0 liga la OC con la PO de Maximo anotada en sus
 * Comentarios, y D1 la descuenta solo si la PO sigue viva en Maximo.
 * SOLO LECTURA: únicamente SELECT.
 *
 * Se corre dentro del contenedor del api, después del pull y el rebuild:
 *   docker compose -f docker-compose.prod.yml exec -T api node scripts/verify-migradas-comentarios.js
 * Si el contenedor no trae scripts/, se pega como heredoc (igual que
 * verify-o2.js). Usa el mapper y las vistas del `dist`. No depende de que ya
 * haya corrido el full de SAP: «antes» (mapper 1.3.0 y D1 con la PO solo
 * existente) y «después» (1.4.0 y D1 con la PO viva) salen del raw
 * (NumAtCard y Comentarios) y del staging de Maximo; el apartado 1 dice si
 * el full ya re-mapeó.
 *
 * Apartados: 1) el full · 2) por año: OC que pasan a migradas, las que se
 * quedan en SAP y por qué, y las de NumAtCard con la PO cancelada · 3) las
 * cifras de Órdenes con «Ambos» (tablero y Reportes), antes y después ·
 * 4) Expeditación · 5) PO con varias OC de SAP vivas · 6) lo que la regla no
 * liga.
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
  .find((d) => fs.existsSync(d + '/integrations/sap/sap.mapper.js'));
const mapper = DIST ? require(DIST + '/integrations/sap/sap.mapper.js') : {};
const views = DIST ? require(DIST + '/common/sql/erp-views.sql.js') : {};

const ANIOS = [2024, 2025, 2026];
const CANCELADA = new Set(['CAN', 'CANCEL']);
const r2 = (n) => Math.round(n * 100) / 100;
const millones = (n) => r2(n / 1e6);
const anioDe = (d) => (d ? new Date(d).getUTCFullYear() : null);
const corto = (t, n = 90) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Mide todo y regresa los números (también los imprime). */
async function medir(prisma, { imprimir = true } = {}) {
  const log = imprimir ? console.log : () => {};
  const tabla = imprimir ? console.table : () => {};

  // OC de SAP: el raw da NumAtCard (y U_POID) para «antes» y «después»
  const ocs = await prisma.$queryRaw(Prisma.sql`
    SELECT s.doc_entry, s.doc_num, s.doc_date, s.cancelled, s.document_status,
           s.currency, s.doc_total::float8 AS total, s.subtotal::float8 AS subtotal,
           s.comments, s.maximo_ponum,
           s.raw ->> 'NumAtCard' AS num_at_card, s.raw ->> 'U_POID' AS u_poid
    FROM sap_purchase_orders s`);
  // Maximo: la revisión vigente de cada PO por sitio (CURRENT_MAXIMO_POS)
  const vigentes = await prisma.$queryRaw(Prisma.sql`
    SELECT ponum, status, currency, total_cost::float8 AS total
    FROM (${views.CURRENT_MAXIMO_POS}) c`);
  const maximo = new Map();
  for (const v of vigentes) {
    const m = maximo.get(v.ponum) || { viva: false, estatus: [], monto: new Map() };
    const viva = !CANCELADA.has(String(v.status || '').toUpperCase());
    m.viva = m.viva || viva;
    m.estatus.push(v.status || '(sin)');
    if (viva && v.currency) m.monto.set(v.currency, (m.monto.get(v.currency) || 0) + (v.total || 0));
    maximo.set(v.ponum, m);
  }

  const filas = ocs.map((o) => {
    const porNumAtCard = mapper.maximoPonumFromNumAtCard({ NumAtCard: o.num_at_card, U_POID: o.u_poid });
    const porComentarios = mapper.maximoPonumFromComments(o.comments);
    const antes = porNumAtCard;
    const despues = porNumAtCard || porComentarios;
    return {
      ...o,
      anio: anioDe(o.doc_date),
      cancelada: o.cancelled === true,
      abierta: o.document_status === 'bost_Open' && o.cancelled !== true,
      porNumAtCard,
      porComentarios,
      antes,
      despues,
      deComentarios: !porNumAtCard && !!porComentarios,
      // D1 de antes: la PO existe; D1 de después: la PO sigue viva
      descuentaAntes: !!antes && maximo.has(antes),
      descuentaDespues: !!despues && !!maximo.get(despues)?.viva,
    };
  });

  // 1) ¿Ya corrió el full con el mapper 1.4.0?
  const [mapperRows] = await prisma.$queryRaw(Prisma.sql`
    SELECT string_agg(DISTINCT mapper_version, ', ') AS versiones FROM sap_purchase_orders`);
  const sinRemapear = filas.filter((f) => (f.maximo_ponum || null) !== (f.despues || null)).length;
  log(`== 1) Mapper esperado ${mapper.SAP_MAPPER_VERSION}; en el staging: ${mapperRows.versiones}. OC con la liga de antes (falta el full de SAP): ${sinRemapear}`);
  log(sinRemapear === 0 ? '   Ya re-mapeó: las pantallas ya muestran el «después».' : '   Falta el full de SAP: hasta entonces solo cambia lo de la PO cancelada (D1).');

  // 2) Por año
  const porAnio = ANIOS.map((anio) => {
    const vivas = filas.filter((f) => f.anio === anio && !f.cancelada);
    const deCom = vivas.filter((f) => f.deComentarios);
    const mxn = (lista) => millones(lista.filter((f) => f.currency === 'MXN').reduce((s, f) => s + (f.total || 0), 0));
    const pasan = deCom.filter((f) => f.descuentaDespues);
    const poCancelada = deCom.filter((f) => maximo.has(f.despues) && !maximo.get(f.despues).viva);
    const poNoExiste = deCom.filter((f) => !maximo.has(f.despues));
    const vuelven = vivas.filter((f) => f.descuentaAntes && !f.descuentaDespues && !f.deComentarios);
    return {
      anio,
      oc_con_po_en_comentarios: deCom.length,
      pasan_a_migradas: pasan.length,
      pasan_mxn_millones: mxn(pasan),
      pasan_en_otra_moneda: pasan.filter((f) => f.currency !== 'MXN').length,
      se_quedan_po_cancelada: poCancelada.length,
      se_quedan_po_no_existe: poNoExiste.length,
      canceladas_en_sap: filas.filter((f) => f.anio === anio && f.cancelada && f.deComentarios).length,
      numatcard_po_cancelada_vuelven_a_sap: vuelven.length,
      vuelven_mxn_millones: mxn(vuelven),
    };
  });
  log('\n== 2) OC de SAP no canceladas, por año: las que ligan sus Comentarios con una PO de Maximo (dev el 1-dic: 53, 28 y 84 con PO en Comentarios; prod: 149, 30 y 86)');
  tabla(porAnio);

  // 3) Órdenes con «Ambos»: SAP contadas una vez + Maximo + ABENT, por moneda
  const maximoAnio = await prisma.$queryRaw(Prisma.sql`
    SELECT c.created_at_source AS fecha, c.currency, c.total_cost::float8 AS total, c.subtotal::float8 AS subtotal
    FROM (${views.CURRENT_MAXIMO_POS}) c
    WHERE coalesce(c.status, '') NOT IN ('CAN', 'CANCEL') AND c.created_at_source IS NOT NULL`);
  const abentAnio = await prisma.$queryRaw(Prisma.sql`
    SELECT created_at AS fecha, amount::float8 AS total
    FROM purchase_orders WHERE is_active = true AND status <> 'cancelada'`);
  const cifras = [];
  for (const anio of ANIOS) {
    const monedas = new Set(filas.filter((f) => f.anio === anio && f.currency).map((f) => f.currency));
    for (const v of maximoAnio) if (anioDe(v.fecha) === anio && v.currency) monedas.add(v.currency);
    for (const moneda of [...monedas].sort((a, b) => (a === 'MXN' ? -1 : b === 'MXN' ? 1 : a.localeCompare(b)))) {
      const sap = filas.filter((f) => f.anio === anio && !f.cancelada && f.currency === moneda);
      const suma = (lista, campo) => lista.reduce((s, f) => s + (f[campo] || 0), 0);
      const sapAntes = sap.filter((f) => !f.descuentaAntes);
      const sapDespues = sap.filter((f) => !f.descuentaDespues);
      const mx = maximoAnio.filter((v) => anioDe(v.fecha) === anio && v.currency === moneda);
      const abent = moneda === 'MXN' ? suma(abentAnio.filter((a) => anioDe(a.fecha) === anio), 'total') : 0;
      const otros = suma(mx, 'total') + abent;
      cifras.push({
        anio,
        moneda,
        sap_antes_m: millones(suma(sapAntes, 'total')),
        sap_despues_m: millones(suma(sapDespues, 'total')),
        ordenes_ambos_antes_m: millones(suma(sapAntes, 'total') + otros),
        ordenes_ambos_despues_m: millones(suma(sapDespues, 'total') + otros),
        cambio_m: millones(suma(sapDespues, 'total') - suma(sapAntes, 'total')),
        cambio_sin_iva_m: millones(suma(sapDespues, 'subtotal') - suma(sapAntes, 'subtotal')),
        oc_sap_antes: sapAntes.length,
        oc_sap_despues: sapDespues.length,
      });
    }
  }
  log('\n== 3) Órdenes con «Ambos» (tarjeta del tablero y Resumen de Reportes del año), con IVA, en millones de su moneda. Solo cambia el lado de SAP; «sin IVA» es el subtotal:');
  tabla(cifras);

  // 4) Expeditación: OC abiertas de SAP que se ligan y PO de Maximo abiertas
  // (APPR/INPRG) que ganan una copia en SAP
  const abiertasNuevas = filas.filter((f) => f.abierta && f.deComentarios);
  const porEstatus = {};
  for (const f of abiertasNuevas) {
    const m = maximo.get(f.despues);
    const estatus = !m ? '(la PO no existe en Maximo: nada cambia)' : m.estatus.join('/');
    porEstatus[estatus] = (porEstatus[estatus] || 0) + 1;
  }
  log(`\n== 4) Expeditación. OC abiertas de SAP que se ligan por sus Comentarios: ${abiertasNuevas.length}. Con la PO en CLOSE salen como «Cerrada en Maximo» y en CAN como «Cancelada en Maximo»; en APPR/INPRG siguen pendientes, con su PO:`);
  tabla(Object.entries(porEstatus).map(([estatus_en_maximo, oc]) => ({ estatus_en_maximo, oc })));
  const copias = (clave) => {
    const porPo = new Map();
    for (const f of filas) {
      const po = f[clave];
      if (!po) continue;
      const c = porPo.get(po) || { abierta: false, cerrada: false, todas_canceladas: true };
      c.abierta = c.abierta || f.abierta;
      c.cerrada = c.cerrada || (!f.cancelada && f.document_status !== 'bost_Open');
      c.todas_canceladas = c.todas_canceladas && f.cancelada;
      porPo.set(po, c);
    }
    return porPo;
  };
  const copiasAntes = copias('antes');
  const copiasDespues = copias('despues');
  const efecto = {};
  for (const v of vigentes) {
    if (!['APPR', 'INPRG'].includes(String(v.status || '').toUpperCase())) continue;
    if (copiasAntes.has(v.ponum) || !copiasDespues.has(v.ponum)) continue;
    const c = copiasDespues.get(v.ponum);
    const k = c.abierta
      ? 'se deja de mostrar en Maximo (sale la fila de SAP)'
      : c.cerrada
        ? 'sale como «Cerrada en SAP»'
        : 'sale como «Cancelada en SAP»';
    efecto[k] = (efecto[k] || 0) + 1;
  }
  log('PO de Maximo en APPR/INPRG que ganan una copia en SAP por los Comentarios:');
  tabla(Object.entries(efecto).map(([que_pasa, po]) => ({ que_pasa, po })));

  // 5) PO con varias OC de SAP vivas (alguna ligada por Comentarios): la
  // suma de SAP contra la PO de Maximo, para revisar las que no cuadran
  const grupos = new Map();
  for (const f of filas) {
    if (!f.despues || f.cancelada) continue;
    const g = grupos.get(f.despues) || [];
    g.push(f);
    grupos.set(f.despues, g);
  }
  const varias = [...grupos].filter(([, g]) => g.length > 1 && g.some((f) => f.deComentarios));
  const revisar = varias
    .map(([po, g]) => {
      const m = maximo.get(po);
      const moneda = g[0].currency;
      const sap = g.filter((f) => f.currency === moneda).reduce((s, f) => s + (f.total || 0), 0);
      const mx = m ? m.monto.get(moneda) || 0 : null;
      return {
        po,
        oc_sap: g.map((f) => `${f.doc_num}${f.deComentarios ? '*' : ''}${f.currency !== moneda ? ` ${f.currency}` : ''}`).join(', '),
        moneda,
        suma_sap: Math.round(sap),
        po_maximo: mx === null ? '(no existe)' : Math.round(mx),
        estatus_maximo: m ? m.estatus.join('/') : '',
      };
    })
    .sort((a, b) => b.suma_sap - a.suma_sap);
  log(`\n== 5) PO con varias OC de SAP vivas, alguna ligada por Comentarios (*): ${revisar.length}. Todas se descuentan si la PO sigue viva; si la suma de SAP pasa a la PO, alguna puede ser otra compra:`);
  tabla(revisar.slice(0, 20));

  // 6) Lo que la regla deja sin ligar a propósito
  const sinLiga = filas.filter(
    (f) => !f.porNumAtCard && !f.porComentarios && /PO\s*-?\s*\d{6}/i.test(f.comments || '') && f.anio >= 2024,
  );
  log(`\n== 6) OC sin NumAtCard con una PO en los Comentarios que la regla NO liga (complementos, pedido de SAP antes de la PO, PO mencionada en otro texto): ${sinLiga.length}. Siguen contando en SAP, como hoy. Para decidir cada una: el total de la PO en Maximo contra las OC de SAP ya ligadas a ella (si la PO cubre también esta OC, es la misma compra):`);
  tabla(
    sinLiga.map((f) => {
      const po = `PO${(/PO\s*-?\s*(\d{6,7})/i.exec(f.comments) || [])[1]}`;
      const m = maximo.get(po);
      const ligadas = (grupos.get(po) || []).filter((g) => g.currency === f.currency);
      return {
        anio: f.anio,
        oc: f.doc_num,
        moneda: f.currency,
        total: Math.round(f.total || 0),
        comentario: corto(f.comments, 60),
        po,
        estatus_maximo: m ? m.estatus.join('/') : '(no existe)',
        total_po_maximo: m ? Math.round(m.monto.get(f.currency) || 0) : null,
        oc_ligadas: ligadas.map((g) => g.doc_num).join(', '),
        suma_ligadas: Math.round(ligadas.reduce((s, g) => s + (g.total || 0), 0)),
      };
    }),
  );
  log('\nListo.');
  return { sinRemapear, porAnio, cifras, revisar, sinLiga: sinLiga.length };
}

module.exports = { medir };

if (!process.env.VERIFY_SIN_CORRER) {
  if (!DIST || typeof mapper.maximoPonumFromComments !== 'function') {
    console.log('<<< el dist no trae el mapper de SAP 1.4.0 (maximoPonumFromComments): falta el pull y el rebuild del api');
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
