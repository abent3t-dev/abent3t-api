/**
 * Almacén — lo que describe a un artículo en una ubicación: descripción,
 * unidad, almacén físico, herramienta, clasificación y si está en su reporte
 * de inventario; y cada ubicación con su grupo. Es el de
 * documentation/inventario_henry/catalogos.js: en CENTRAL se usa lo de su
 * INVENTARIO AL CORTE (9-nov); fuera de CENTRAL su reporte no aplica y sale de
 * Maximo.
 */
import type { Base } from './base';
import { CENTRAL, GRUPOS, type Modelo } from './calculo';

const NULO = /^~null~$/i;

export interface Ubicacion {
  clave: string;
  descripcion: string;
  tipo: string;
  grupo: string;
}

export type Catalogos = ReturnType<typeof crearCatalogos>;

export function crearCatalogos(base: Base, m: Modelo) {
  const { t } = base;
  const inv = new Map(
    t.INVENTORY.map((r) => [`${r.ITEMNUM}|${r.LOCATION}`, r]),
  );
  const item = new Map(t.ITEM.map((r) => [r.ITEMNUM, r]));
  const suyo = new Map(base.inventario.map((r) => [r.parte, r]));
  // Descripción: la de su reporte; si no está ahí, la última de una salida o de una entrada (en español, como la ven ellos), o la de ITEM.
  const ultima = new Map<string, string>();
  const movimientos = [
    ...t.MATRECTRANS.map((r) => ({
      ITEMNUM: r.ITEMNUM,
      DESCRIPTION: r.DESCRIPTION,
      TRANSDATE: r.TRANSDATE,
      MATUSETRANSID: r.MATUSETRANSID,
    })),
    ...t.MATUSETRANS.map((u) => ({
      ITEMNUM: u.ITEMNUM,
      DESCRIPTION: u.DESCRIPTION,
      TRANSDATE: u.TRANSDATE,
      MATUSETRANSID: u.MATUSETRANSID,
    })),
  ]
    .filter((r) => r.DESCRIPTION.trim() && !NULO.test(r.DESCRIPTION.trim()))
    .sort(
      (a, b) =>
        a.TRANSDATE.localeCompare(b.TRANSDATE) ||
        (a.MATUSETRANSID ? 1 : 0) - (b.MATUSETRANSID ? 1 : 0),
    );
  for (const r of movimientos) ultima.set(r.ITEMNUM, r.DESCRIPTION.trim());
  const descripcionItem = (a: string) => {
    const d = (item.get(a)?.DESCRIPTION ?? '').trim();
    return NULO.test(d) ? '' : d;
  };
  const descripcion = (a: string) =>
    suyo.get(a)?.descripcion || ultima.get(a) || descripcionItem(a);
  // Almacén físico: en CENTRAL, el de su reporte (versión 1); en las demás, el campo propio PHYSSTORELOC del inventario de esa ubicación.
  const fisico = (a: string, loc: string) =>
    loc === CENTRAL && suyo.has(a)
      ? suyo.get(a)!.fisico
      : (inv.get(`${a}|${loc}`)?.PHYSSTORELOC ?? '').trim();
  const unidad = (a: string, loc: string) =>
    (inv.get(`${a}|${loc}`)?.ISSUEUNIT ?? '').trim() ||
    (inv.get(`${a}|${CENTRAL}`)?.ISSUEUNIT ?? '').trim() ||
    (item.get(a)?.ISSUEUNIT ?? '').trim();
  const herramienta = (a: string) => item.get(a)?.ITEMTYPE === 'TOOL';
  const enSuInventario = (a: string, loc: string) =>
    loc === CENTRAL ? suyo.has(a) : null;

  // Clasificación: la de su reporte; si no está ahí, la ruta de su clase en Maximo (CLASSSTRUCTURE de la descarga de apoyo, como
  // 'PARTES \ MEC \ BOYA'); sin esa descarga, la de otro artículo de su reporte con la misma clase. Las herramientas sin clase, HERRAMIENTAS.
  const clases = new Map(
    (base.apoyo?.CLASSSTRUCTURE ?? []).map((c) => [c.CLASSSTRUCTUREID, c]),
  );
  const ruta = (id: string) => {
    const partes: string[] = [];
    const vistos = new Set<string>();
    for (
      let c = clases.get(id);
      c && !vistos.has(c.CLASSSTRUCTUREID) && partes.length < 12;
      c = c.PARENT ? clases.get(c.PARENT) : undefined
    ) {
      vistos.add(c.CLASSSTRUCTUREID);
      partes.unshift(c.CLASSIFICATIONID.trim());
    }
    return partes.filter(Boolean).join(' \\ ');
  };
  const porClase = new Map<string, string>();
  for (const r of base.inventario) {
    const i = item.get(r.parte);
    if (i?.CLASSSTRUCTUREID && r.clasificacion)
      porClase.set(i.CLASSSTRUCTUREID, r.clasificacion);
  }
  const deClase = (a: string) => {
    const id = item.get(a)?.CLASSSTRUCTUREID;
    return id ? ruta(id) || porClase.get(id) || '' : '';
  };
  const clasificacion = (a: string) =>
    suyo.get(a)?.clasificacion ||
    deClase(a) ||
    (herramienta(a) ? 'HERRAMIENTAS' : '');

  // Las ubicaciones: clave, descripción y tipo de Maximo, y el grupo del reporte.
  const ubicacion = (loc: string): Ubicacion => {
    const l = m.ubicaciones.get(loc);
    return {
      clave: loc,
      descripcion: (l?.DESCRIPTION ?? '').trim(),
      tipo: (l?.TYPE ?? '').trim(),
      grupo: m.grupoDe(loc),
    };
  };
  const orden = GRUPOS as readonly string[];
  const ordenUbicacion = (a: string, b: string) =>
    orden.indexOf(m.grupoDe(a)) - orden.indexOf(m.grupoDe(b)) ||
    a.localeCompare(b);

  return {
    descripcion,
    fisico,
    unidad,
    herramienta,
    enSuInventario,
    clasificacion,
    ubicacion,
    ordenUbicacion,
    suyo,
  };
}
