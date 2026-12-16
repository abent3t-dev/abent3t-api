/**
 * Almacén — la revisión de un corte calculado con una base: lo que no debe
 * pasar al consultar otras fechas (documentation/ALMACEN.md, "Consultas a
 * cualquier fecha y hora"). La corre la carga de la base
 * (scripts/almacen-cargar-base.ts), que no carga si algo falla, en cada
 * cierre de mes del rango; y documentation/inventario_henry/pruebas/
 * barrido_cortes.ts.
 */
import type { Base } from './base';
import { crearModelo, red, ZONA } from './calculo';

export interface RevisionCorte {
  corte: string;
  problemas: string[];
  /** Los saldos negativos que deja el cálculo hacia atrás (no entran y se avisan). */
  negativos: number;
  unidades: number;
}

/**
 * Los cortes que se revisan: cada cierre de mes del rango de la base, su
 * último momento y el de la lectura de Maximo, que puede ser después (desde
 * el 15-dic el rango llega al cierre del día que se pidió y la lectura es del
 * día siguiente).
 */
export function cortesDeRevision(base: Base): string[] {
  const { desde, hasta } = base.consulta;
  const cortes: string[] = [];
  for (let y = Number(desde.slice(0, 4)); y <= Number(hasta.slice(0, 4)); y++)
    for (let m = 1; m <= 12; m++) {
      const fin = `${new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)}T23:59:59`;
      if (fin >= desde && fin <= hasta) cortes.push(fin);
    }
  const lectura = base.fuente.inicio;
  return [...cortes, hasta, ...(lectura > hasta ? [lectura] : [])];
}

const ejemplos = (l: string[]) =>
  `${l.length} (por ejemplo, ${l.slice(0, 3).join(', ')})`;

export function revisarCorte(base: Base, corte: string): RevisionCorte {
  const m = crearModelo(base, corte);
  const { capas, usado } = m.cubrirTodo();
  const problemas: string[] = [];
  // Ningún saldo sin almacén ni de la zona: la zona sale de las recepciones.
  const raras = [...m.saldo.keys()].filter((k) => {
    const loc = k.split('|')[1];
    return !loc || loc === ZONA;
  });
  if (raras.length)
    problemas.push(`saldos sin almacén o en la zona: ${ejemplos(raras)}`);
  // Cada artículo-almacén con saldo queda cubierto exacto, y la zona con lo que sigue en ella.
  const cubierto = new Map<string, number>();
  for (const c of capas) {
    const k = `${c.art}|${c.loc}`;
    cubierto.set(k, red((cubierto.get(k) || 0) + c.cantidad));
  }
  const malCubiertos = [...m.saldo]
    .filter(([k, q]) => q > 0 && Math.abs((cubierto.get(k) || 0) - q) > 1e-6)
    .map(([k]) => k);
  if (malCubiertos.length)
    problemas.push(
      `saldos que no quedan cubiertos exacto: ${ejemplos(malCubiertos)}`,
    );
  const zona = red(m.recepciones.reduce((s, e) => s + e.enZona, 0));
  const zonaCapas = red(
    capas.filter((c) => c.loc === ZONA).reduce((s, c) => s + c.cantidad, 0),
  );
  if (Math.abs(zona - zonaCapas) > 1e-6)
    problemas.push(
      `la zona de recepción: ${zona} en las recepciones y ${zonaCapas} en el reporte`,
    );
  // Ninguna recepción se usa por más de lo que entró.
  const porId = new Map(m.recepciones.map((e) => [e.id, e]));
  const deMas = [...usado]
    .filter(([id, q]) => {
      const e = porId.get(id);
      return !e || q > (e.directa ? e.neto : e.recibidoEnAlmacen) + 1e-6;
    })
    .map(([id]) => String(id));
  if (deMas.length)
    problemas.push(`recepciones usadas de más: ${ejemplos(deMas)}`);
  // Lo que sale de la zona no pasa de lo recibido: si pasa, hay traslados repetidos que el cálculo no reconoce como tales.
  const zonaDeMas = m.recepciones
    .filter((e) => !e.directa && e.r.TOSTORELOC === ZONA)
    .filter(
      (e) =>
        (m.porRef.get(e.id) || [])
          .filter((x) => m.sacaDeLaZona(x) && x.TRANSDATE <= corte)
          .reduce((s, x) => s + x.QUANTITY, 0) >
        e.recibido + 1e-6,
    )
    .map((e) => String(e.id));
  if (zonaDeMas.length)
    problemas.push(
      `recepciones con más traslados desde la zona que lo recibido: ${ejemplos(zonaDeMas)}`,
    );
  // Al momento de la lectura, el saldo es el de Maximo (si el rango termina antes, a su último momento no tiene por qué serlo).
  if (corte === base.fuente.inicio) {
    const hoy = new Map<string, number>();
    for (const b of base.t.INVBALANCES)
      if (b.CURBAL && b.LOCATION !== ZONA) {
        const k = `${b.ITEMNUM}|${b.LOCATION}`;
        hoy.set(k, (hoy.get(k) || 0) + b.CURBAL);
      }
    const distintos = [...new Set([...hoy.keys(), ...m.saldo.keys()])].filter(
      (k) => Math.abs((hoy.get(k) || 0) - (m.saldo.get(k) || 0)) > 1e-6,
    );
    if (distintos.length)
      problemas.push(
        `al momento de la lectura, saldos distintos de los de Maximo: ${ejemplos(distintos)}`,
      );
  }
  return {
    corte,
    problemas,
    negativos: m.negativos.length,
    unidades: red(capas.reduce((s, c) => s + c.cantidad, 0)),
  };
}
