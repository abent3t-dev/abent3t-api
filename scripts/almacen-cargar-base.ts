/**
 * Almacén (0029) — carga la base para consultar el inventario a cualquier
 * fecha y hora (documentation/ALMACEN.md, "Consultas a cualquier fecha y
 * hora").
 *
 * Lee el paquete que arma documentation/inventario_henry/exportar_base.js con
 * la lectura de Maximo (por omisión, scripts/data/almacen-base.json.gz, que
 * git ignora: lleva costos del cliente). Lo valida (src/almacen/consulta/
 * base.ts) y, antes de escribir, lo prueba; si algo falla, no carga:
 *   - cada cierre de mes del rango y el último momento pasan la revisión de
 *     src/almacen/consulta/revision.ts (ningún saldo sin almacén ni en la zona,
 *     todo cubierto exacto, ninguna recepción de más, lo que sale de la zona no
 *     pasa de lo recibido y, al momento de la lectura, el saldo de Maximo);
 *   - los cortes cargados de la versión 2 en el rango (el del 9-nov; tiene que
 *     haber al menos uno) dan lo mismo calculados: mismos totales y filas.
 * Por el sha256 del archivo:
 *   1. si esa base ya está publicada, no hace nada;
 *   2. si es una reemplazada, la vuelve a publicar;
 *   3. si es nueva, deja 'reemplazado' la publicada y la publica.
 *
 * USO (por omisión, modo de prueba: corre todo en una transacción y la deshace):
 *   npm run almacen:cargar-base
 *   npm run almacen:cargar-base -- --por "Alex" --sha256 <sha256 del archivo> --commit
 *   opciones: --archivo <ruta.json.gz>  --por <quién carga>  --sha256 <64 hex>
 * Con --commit pide --sha256: así se carga el archivo que se revisó (la prueba
 * en seco lo imprime).
 *
 * Se niega a correr con NODE_ENV=production: en prod se corre desde un
 * contenedor efímero con DATABASE_URL de prod, como almacen:cargar.
 */
import 'dotenv/config';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { filasPorTabla, leerBase } from '../src/almacen/consulta/base';
import { Motor } from '../src/almacen/consulta/motor';
import {
  cortesDeRevision,
  revisarCorte,
} from '../src/almacen/consulta/revision';

const COMMIT = process.argv.includes('--commit');
const opcion = (nombre: string): string | null => {
  const i = process.argv.indexOf(nombre);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
};
const log = (msg: string) => console.log(msg);
const pesos = (x: number) =>
  `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** 'AAAA-MM-DDTHH:MM:SS' (hora de México) → Date que Prisma escribe tal cual en un timestamp sin zona. */
const sinZona = (f: string) => new Date(`${f}Z`);

class Deshacer extends Error {}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Guardia: almacen:cargar-base no corre con NODE_ENV=production. Córrelo desde un contenedor efímero con DATABASE_URL de prod.',
    );
  }
  const ruta =
    opcion('--archivo') ?? join(__dirname, 'data', 'almacen-base.json.gz');
  if (!existsSync(ruta)) throw new Error(`No está la base: ${ruta}`);
  const datos = readFileSync(ruta);
  const sha256 = createHash('sha256').update(datos).digest('hex');
  const por =
    opcion('--por') ??
    process.env.USER ??
    process.env.USERNAME ??
    'almacen:cargar-base';
  const esperado = opcion('--sha256')?.trim().toLowerCase() ?? null;

  log(`Base: ${ruta} (${Math.round(datos.length / 1024)} KB)`);
  log(`  sha256 del archivo: ${sha256}`);
  const { base, problemas } = leerBase(datos);
  log(
    `  lectura de Maximo: ${base.fuente.archivo}, del ${base.fuente.inicio} al ${base.fuente.fin}`,
  );
  log(
    `  se puede consultar del ${base.consulta.desde} al ${base.consulta.hasta}`,
  );
  const filas = filasPorTabla(base);
  log(
    `  ${Object.entries(filas)
      .map(([k, v]) => `${k} ${v}`)
      .join(' · ')}`,
  );
  if (esperado !== null && esperado !== sha256)
    problemas.push(
      `el archivo no es el que se revisó: su sha256 empieza con ${sha256.slice(0, 12)}… y --sha256 con ${esperado.slice(0, 12)}…`,
    );
  if (COMMIT && esperado === null)
    problemas.push(
      'con --commit hace falta --sha256 <sha256 del archivo> (la prueba en seco lo imprime)',
    );
  if (problemas.length) {
    log(`\nLa base no se carga (${problemas.length} problemas):`);
    for (const x of problemas.slice(0, 30)) log(`  - ${x}`);
    process.exitCode = 1;
    return;
  }

  // Prueba 1: cada cierre de mes y el último momento pasan la revisión.
  const t0 = Date.now();
  const revisados = cortesDeRevision(base).map((c) => revisarCorte(base, c));
  const conProblemas = revisados.filter((r) => r.problemas.length);
  if (conProblemas.length) {
    log(
      `\n${conProblemas.length} de ${revisados.length} cortes no pasan la revisión. No se carga.`,
    );
    for (const r of conProblemas.slice(0, 10))
      log(`  - ${r.corte}: ${r.problemas.join('; ')}`);
    process.exitCode = 1;
    return;
  }
  const negativos = revisados.filter((r) => r.negativos).length;
  const { hasta } = base.consulta;
  const lectura = base.fuente.inicio > hasta ? base.fuente.inicio : null;
  log(
    `  Prueba: los ${revisados.length - (lectura ? 2 : 1)} cierres de mes y el ${hasta}${lectura ? ` (el último momento que se puede consultar) y el ${lectura} (el de la lectura)` : ''} pasan la revisión; al momento de la lectura el saldo es el de Maximo. En ${negativos} cierres el cálculo deja algún saldo negativo (se avisa en la consulta). ${Math.round((Date.now() - t0) / 1000)} s.`,
  );

  const prisma = new PrismaService();
  await prisma.$connect();
  let resumen = '';
  let nadaQueHacer = false;
  try {
    // Prueba 2: los cortes cargados de la versión 2 que caen en el rango dan lo mismo calculados que cargados (al menos uno).
    const cortes = await prisma.almacen_cortes.findMany({
      where: {
        estado: 'publicado',
        version_reporte: { gte: 2 },
        fecha_corte: {
          gte: sinZona(base.consulta.desde),
          lte: sinZona(base.consulta.hasta),
        },
      },
      select: {
        id: true,
        fecha_corte: true,
        version_reporte: true,
        total_pesos: true,
        total_pesos_oc: true,
        unidades: true,
        _count: { select: { almacen_existencias: true } },
      },
    });
    if (!cortes.length) {
      log(
        '\nNo hay un corte cargado de la versión 2 en el rango para comparar lo calculado. No se carga.',
      );
      process.exitCode = 1;
      return;
    }
    const motor = new Motor();
    motor.cargar('prueba', datos);
    for (const c of cortes) {
      const fecha = c.fecha_corte.toISOString().slice(0, 19);
      const r = motor.consulta('prueba', fecha);
      const cuadra =
        Math.abs(r.totales.pesos - Number(c.total_pesos)) < 0.01 &&
        Math.abs(r.totales.pesosOc - Number(c.total_pesos_oc)) < 0.01 &&
        Math.abs(r.totales.unidades - Number(c.unidades)) < 1e-4 &&
        r.existencias.length === c._count.almacen_existencias;
      log(
        `  Prueba: al ${fecha} da ${pesos(r.totales.pesos)} (${pesos(r.totales.pesosOc)} con el de la OC) y ${r.existencias.length} filas; el corte cargado (versión ${c.version_reporte}) dice ${pesos(Number(c.total_pesos))} (${pesos(Number(c.total_pesos_oc))}) y ${c._count.almacen_existencias} filas: ${cuadra ? 'cuadra' : 'NO CUADRA'}.`,
      );
      if (!cuadra) {
        log('\nLo calculado no cuadra con el corte cargado. No se carga.');
        process.exitCode = 1;
        return;
      }
    }

    await prisma.$transaction(
      async (tx) => {
        const publicada = await tx.almacen_bases.findFirst({
          where: { estado: 'publicado' },
          select: { id: true, datos_sha256: true },
        });
        const misma = await tx.almacen_bases.findUnique({
          where: { datos_sha256: sha256 },
          select: { id: true, estado: true },
        });
        if (misma?.estado === 'publicado') {
          resumen = 'Esa base ya está cargada y publicada. No se hace nada.';
          nadaQueHacer = true;
          throw new Deshacer();
        }
        if (publicada)
          await tx.almacen_bases.update({
            where: { id: publicada.id },
            data: { estado: 'reemplazado', reemplazado_en: new Date() },
            select: { id: true },
          });
        let id: string;
        if (misma) {
          await tx.almacen_bases.update({
            where: { id: misma.id },
            data: { estado: 'publicado', reemplazado_en: null },
            select: { id: true },
          });
          id = misma.id;
        } else {
          const nueva = await tx.almacen_bases.create({
            data: {
              formato: base.formato,
              lectura_archivo: base.fuente.archivo.slice(0, 120),
              lectura_sha256: base.fuente.sha256,
              leido_desde: sinZona(base.fuente.inicio),
              leido_hasta: sinZona(base.fuente.fin),
              consulta_desde: sinZona(base.consulta.desde),
              consulta_hasta: sinZona(base.consulta.hasta),
              // Prisma pide un Uint8Array con su propio ArrayBuffer (un Buffer puede compartirlo)
              datos: new Uint8Array(datos),
              datos_sha256: sha256,
              filas: filas as Prisma.InputJsonValue,
              cargado_por: por.slice(0, 120),
            },
            select: { id: true },
          });
          id = nueva.id;
        }
        // Lo publicado: una sola base, esta, con sus bytes.
        const publicadas = await tx.almacen_bases.findMany({
          where: { estado: 'publicado' },
          select: { id: true, datos_sha256: true },
        });
        const guardada = await tx.almacen_bases.findUnique({
          where: { id },
          select: { datos: true },
        });
        const fallas: string[] = [];
        if (publicadas.length !== 1 || publicadas[0].id !== id)
          fallas.push(
            `bases publicadas: ${publicadas.length}, y debe ser solo esta`,
          );
        if (
          !guardada ||
          createHash('sha256').update(guardada.datos).digest('hex') !== sha256
        )
          fallas.push('los bytes guardados no dan el sha256 del archivo');
        if (fallas.length)
          throw new Error(`Lo escrito no cuadra: ${fallas.join('; ')}`);
        resumen = `${misma ? 'La base vuelve a quedar publicada' : 'Base publicada'}${publicada ? ', reemplaza a la anterior' : ''}: se puede consultar del ${base.consulta.desde} al ${base.consulta.hasta}.`;
        if (!COMMIT) throw new Deshacer();
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
    log(`\n${resumen}`);
    log(COMMIT ? 'Escrito (--commit).' : '');
  } catch (e) {
    if (!(e instanceof Deshacer)) throw e;
    log(`\n${resumen}`);
    if (!COMMIT && !nadaQueHacer)
      log(
        'Modo de prueba: no se escribió nada. Para escribir, agrega --sha256 <sha256 del archivo> --commit.',
      );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
