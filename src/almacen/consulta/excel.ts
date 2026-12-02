/**
 * Almacén — el Excel de una consulta: las hojas del reporte entregado
 * (documentation/inventario_henry/reporte.js, escribir()), sin la conciliación
 * con su FIFO, que solo aplica al 9-nov, y con la hoja "Saldos negativos"
 * cuando el cálculo deja alguno a ese momento. Las fórmulas y los formatos son los
 * del reporte; Excel recalcula al abrir.
 */
import * as ExcelJS from 'exceljs';
import type { Base } from './base';
import { GRUPOS, red, type Modelo } from './calculo';
import { fechaLarga, notasConsulta } from './notas';
import {
  dia,
  mesAnio,
  VERSION_REPORTE,
  type Filas,
  type ResumenUbicacion,
} from './reporte';

const AZUL = 'FF1F3864',
  GRIS = 'FFF2F2F2';
const F = {
  pesos: '#,##0.00',
  tc: '0.0000',
  cant: '#,##0.####',
  fecha: 'dd/mm/yyyy hh:mm',
  dia: 'dd/mm/yyyy',
  pct: '0%',
};
const MESES = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];
/** Las fechas de Maximo son hora de México sin zona: van tal cual (como UTC, que Excel no corre). */
const comoFecha = (f: string | null | undefined) =>
  f ? new Date(`${f.slice(0, 19)}Z`) : null;
/** '2026-10-01T00:00:00' → '1-oct-2026' (como en los encabezados del reporte). */
const diaCorto = (f: string) =>
  `${Number(f.slice(8, 10))}-${MESES[Number(f.slice(5, 7)) - 1]}-${f.slice(0, 4)}`;
const letra = (i: number) => {
  let s = '';
  for (let k = i; k > 0; k = Math.floor((k - 1) / 26))
    s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
};
const pintaEncabezado = (row: ExcelJS.Row) => {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.height = 32;
  row.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: AZUL } };
  });
};
interface Columna {
  t: string;
  k: string;
  w: number;
  f?: string;
}
/** Encabezado congelado; regresa la letra de cada columna por su clave (para las fórmulas). */
const encabezado = (ws: ExcelJS.Worksheet, cols: Columna[]) => {
  ws.columns = cols.map((c) => ({
    header: c.t,
    key: c.k,
    width: c.w,
    style: c.f ? { numFmt: c.f } : {},
  }));
  pintaEncabezado(ws.getRow(1));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return Object.fromEntries(cols.map((c, i) => [c.k, letra(i + 1)]));
};
const filaTotal = (
  ws: ExcelJS.Worksheet,
  valores: Record<string, unknown> | unknown[],
) => {
  const r = ws.addRow(valores);
  r.font = { bold: true };
  r.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRIS } };
  });
  return r;
};
const siNo = (v: boolean | null) =>
  v === null ? 'No aplica' : v ? 'Sí' : 'No';
const subtotal = (col: string, ultima: number) => ({
  formula: `SUBTOTAL(9,${col}2:${col}${ultima})`,
});

/** 'Inventario al corte 5-oct-2026 3-50 pm (consulta).xlsx': ASCII, va en la cabecera de la descarga. */
export function nombreExcel(corte: string): string {
  const h = Number(corte.slice(11, 13)),
    mm = corte.slice(14, 16);
  return `Inventario al corte ${diaCorto(corte)} ${h % 12 || 12}${mm === '00' ? '' : `-${mm}`} ${h < 12 ? 'am' : 'pm'} (consulta).xlsx`;
}

export async function excelConsulta(
  base: Base,
  m: Modelo,
  filas: Filas,
  calculadoEn: string,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Inxeniux';
  wb.created = new Date();
  // Excel recalcula todo al abrir: exceljs no guarda el resultado de una fórmula cuando es 0.
  wb.calcProperties.fullCalcOnLoad = true;
  const d = filas.dev,
    dt = d.totales;
  const desde = diaCorto(filas.desde);

  // Resumen.
  const wr = wb.addWorksheet('Resumen');
  wr.columns = [26, 16, 40, 11, 13, 13, 20, 20, 12, 13].map((width) => ({
    width,
  }));
  const titulo = (txt: string, size = 12) => {
    const r = wr.addRow([txt]);
    r.font = { bold: true, color: { argb: AZUL }, size };
    return r;
  };
  const nota = (txt: string) => {
    wr.addRow([txt]).font = { italic: true, color: { argb: 'FF595959' } };
  };
  titulo(`Inventario al corte del ${fechaLarga(filas.corte)}`, 14);
  wr.addRow([
    `Calculado en la plataforma el ${dia(calculadoEn)} con las reglas de la versión ${VERSION_REPORTE} del reporte. Todos los almacenes y ubicaciones de Maximo con saldo al corte.`,
  ]);
  wr.addRow([
    `Fuente: Maximo de Abent 3T, leído el ${dia(base.fuente.inicio)} de ${base.fuente.inicio.slice(11, 16)} a ${base.fuente.fin.slice(11, 16)} (hora de México).`,
  ]);
  nota(
    'No se ha revisado contra un reporte de Contabilidad de esta fecha: el que se revisó es el del 9 de noviembre de 2026 a las 8:00 a. m.',
  );
  wr.addRow([]);
  titulo('Inventario por almacén');
  const hu = wr.addRow([
    'Grupo',
    'Almacén',
    'Descripción',
    'Artículos',
    'Unidades',
    'Unidades con costo',
    'Importe en pesos (tipo de cambio del día de la entrada)',
    'Importe en pesos (tipo de cambio de la OC)',
    'Artículos sin costo',
    'Unidades sin costo',
  ]);
  pintaEncabezado(hu);
  hu.height = 45;
  const numeros = (r: ExcelJS.Row) => {
    [5, 6, 10].forEach((i) => {
      r.getCell(i).numFmt = F.cant;
    });
    [7, 8].forEach((i) => {
      r.getCell(i).numFmt = F.pesos;
    });
  };
  const ub = filas.ubicaciones;
  const totalDe = (l: ResumenUbicacion[]) => ({
    articulos: new Set(l.flatMap((f) => f.partes)).size,
    unidades: red(l.reduce((s, f) => s + f.unidades, 0)),
    conCosto: red(l.reduce((s, f) => s + f.conCosto, 0)),
    pesos: red(
      l.reduce((s, f) => s + f.pesos, 0),
      6,
    ),
    pesosOC: red(
      l.reduce((s, f) => s + f.pesosOC, 0),
      6,
    ),
    articulosSin: new Set(l.flatMap((f) => f.partesSin)).size,
    sin: red(l.reduce((s, f) => s + f.sin, 0)),
  });
  for (const g of GRUPOS) {
    const l = ub.filter((f) => f.grupo === g);
    if (!l.length) continue;
    for (const f of l)
      numeros(
        wr.addRow([
          f.grupo,
          f.clave,
          f.descripcion,
          f.articulos,
          f.unidades,
          f.conCosto,
          f.pesos,
          f.pesosOC,
          f.articulosSin,
          f.sin,
        ]),
      );
    if (l.length > 1) {
      const s = totalDe(l);
      numeros(
        filaTotal(wr, [
          `Total ${g.toLowerCase()}`,
          '',
          '',
          s.articulos,
          s.unidades,
          s.conCosto,
          s.pesos,
          s.pesosOC,
          s.articulosSin,
          s.sin,
        ]),
      );
    }
  }
  const s = totalDe(ub);
  numeros(
    filaTotal(wr, [
      'Total',
      '',
      '',
      s.articulos,
      s.unidades,
      s.conCosto,
      s.pesos,
      s.pesosOC,
      s.articulosSin,
      s.sin,
    ]),
  );
  wr.addRow([]);
  nota(
    'Artículos cuenta cada parte una vez por almacén; en los totales, una vez.',
  );
  if (filas.negativos.length)
    nota(
      `El cálculo deja ${filas.negativos.length} ${filas.negativos.length === 1 ? 'artículo-almacén' : 'artículos-almacén'} con saldo negativo a ese momento: no entran aquí y van en la hoja "Saldos negativos".`,
    );
  wr.addRow([]);
  titulo(`Devoluciones sin orden de trabajo, del ${desde} al corte`);
  const kv: [string, string | number][] = [
    ['Líneas', dt.lineas],
    ['Unidades', dt.unidades],
    ['Artículos', dt.articulos],
    ['Documentos de uso de Maximo', dt.documentos],
    [
      'En CENTRAL',
      `${dt.centralLineas} líneas, ${dt.centralUnidades.toLocaleString('en-US')} unidades`,
    ],
    [
      'En otras ubicaciones',
      `${dt.otrasLineas} líneas, ${dt.otrasUnidades.toLocaleString('en-US')} unidades`,
    ],
    ['Con costo 0 en Maximo', `${dt.costoCero} líneas`],
    ['Valor a costo de compra (tipo de cambio del día)', red(dt.pesos, 2)],
    ['Valor a costo de compra (tipo de cambio de la OC)', red(dt.pesosOC, 2)],
    [
      'Valor de las líneas con costo 0 en Maximo (tipo de cambio del día)',
      red(dt.pesosCostoCero, 2),
    ],
    ['Valor que les da Maximo (dólares)', red(dt.usdMaximo, 2)],
    [
      `Antes del ${desde}${dt.primeraFecha && dt.antes ? ` (desde ${mesAnio(dt.primeraFecha)})` : ''}`,
      `${dt.antes} devoluciones sin orden de trabajo ni salida ligada en total`,
    ],
    ...Object.entries(dt.porMarca).map(([k, v]): [string, string] => [
      k,
      `${v} artículos`,
    ]),
  ];
  for (const [k, v] of kv) {
    const r = wr.addRow([k, v]);
    r.getCell(1).font = { bold: true };
    if (typeof v === 'number')
      r.getCell(2).numFmt = /Valor/.test(k) ? F.pesos : F.cant;
  }
  wr.addRow([]);
  titulo('Por día');
  pintaEncabezado(
    wr.addRow(['Fecha', 'Líneas', 'Unidades', 'Documentos de uso']),
  );
  for (const x of d.porDia) {
    const r = wr.addRow([
      comoFecha(`${x.dia}T00:00:00`),
      x.lineas,
      x.unidades,
      x.documentos,
    ]);
    r.getCell(1).numFmt = F.dia;
    r.getCell(3).numFmt = F.cant;
  }
  wr.addRow([]);
  // Sin la descarga de apoyo, el documento es su identificador interno (no el número que se ve en Maximo) y no hay descripción.
  titulo('Por documento de uso');
  const conDesc = dt.lineasConDescripcion > 0;
  pintaEncabezado(
    wr.addRow([
      dt.conDocumentos ? 'Documento' : 'Id del documento',
      'Fecha',
      ...(conDesc ? ['Descripción del documento'] : []),
      'Líneas',
      'Unidades',
      'Almacén',
    ]),
  );
  for (const x of d.porDocumento) {
    const r = wr.addRow([
      x.documento,
      comoFecha(x.fecha),
      ...(conDesc ? [x.descripcion] : []),
      x.lineas,
      x.unidades,
      x.almacenes,
    ]);
    r.getCell(2).numFmt = F.dia;
    r.getCell(conDesc ? 5 : 4).numFmt = F.cant;
  }
  wr.addRow([]);
  titulo(
    'Devoluciones sin orden de trabajo por mes (todas las ubicaciones, desde 2019)',
  );
  pintaEncabezado(wr.addRow(['Mes', 'Líneas', 'Unidades']));
  for (const x of d.porMes) {
    const r = wr.addRow([mesAnio(x.mes), x.lineas, x.unidades]);
    r.getCell(3).numFmt = F.cant;
  }

  // Existencias al corte (lo que tiene costo). Las primeras columnas son las de sus dos reportes (inventario y FIFO), en su orden.
  const ws = wb.addWorksheet('Existencias al corte');
  const cols: Columna[] = [
    { t: 'Parte', k: 'parte', w: 10 },
    { t: 'Descripción', k: 'descripcion', w: 48 },
    { t: 'Almacén', k: 'almacen', w: 13 },
    { t: 'Almacén físico', k: 'fisico', w: 12 },
    { t: 'Costo', k: 'costo', w: 13, f: F.pesos },
    { t: 'Moneda', k: 'moneda', w: 8 },
    { t: 'Cantidad', k: 'cantidad', w: 10, f: F.cant },
    { t: 'Unidad de medida', k: 'unidad', w: 9 },
    { t: 'Fecha', k: 'fecha', w: 16, f: F.fecha },
    { t: 'Importe en la moneda', k: 'importe', w: 15, f: F.pesos },
    { t: 'Tipo de cambio', k: 'tc', w: 10, f: F.tc },
    { t: 'Importe en pesos', k: 'pesos', w: 16, f: F.pesos },
    { t: 'Costo unitario en pesos', k: 'unitPesos', w: 14, f: F.pesos },
    { t: 'Origen', k: 'origen', w: 22 },
    { t: 'OC', k: 'oc', w: 13 },
    { t: 'Fecha de captura', k: 'captura', w: 16, f: F.fecha },
    { t: 'De dónde sale el tipo de cambio', k: 'fuenteTc', w: 22 },
    { t: 'Tipo de cambio de la OC', k: 'tcOC', w: 11, f: F.tc },
    {
      t: 'De dónde sale el tipo de cambio de la OC',
      k: 'fuenteTcOC',
      w: 24,
    },
    {
      t: 'Importe en pesos con el tipo de cambio de la OC',
      k: 'pesosOC',
      w: 16,
      f: F.pesos,
    },
    {
      t: 'Saldo del artículo en el almacén al corte',
      k: 'saldo',
      w: 11,
      f: F.cant,
    },
    {
      t: `Unidades del artículo que regresaron al almacén desde el ${desde}`,
      k: 'devueltoOct',
      w: 13,
      f: F.cant,
    },
    { t: 'Herramienta', k: 'herr', w: 9 },
    { t: 'En su reporte de inventario (9-nov)', k: 'enSuInv', w: 10 },
    { t: 'Unidad de la entrada', k: 'unidadEntrada', w: 9 },
    { t: 'Nota', k: 'nota', w: 60 },
    { t: 'Descripción del almacén', k: 'ubicDescripcion', w: 32 },
    { t: 'Grupo', k: 'grupo', w: 22 },
    { t: 'Clasificación', k: 'clasificacion', w: 30 },
  ];
  const col = encabezado(ws, cols);
  filas.existencias.forEach((x, i) => {
    const r = i + 2;
    ws.addRow({
      parte: x.parte,
      descripcion: x.descripcion,
      almacen: x.almacen,
      fisico: x.fisico,
      costo: x.costo,
      moneda: x.moneda,
      cantidad: x.cantidad,
      unidad: x.unidad,
      fecha: comoFecha(x.fecha),
      importe: {
        formula: `${col.costo}${r}*${col.cantidad}${r}`,
        result: red(x.costo * x.cantidad, 6),
      },
      tc: x.tc,
      pesos: {
        formula: `${col.importe}${r}*${col.tc}${r}`,
        result: red(x.costo * x.cantidad * x.tc, 6),
      },
      unitPesos: {
        formula: `${col.costo}${r}*${col.tc}${r}`,
        result: red(x.costo * x.tc, 6),
      },
      origen: x.origen,
      oc: x.oc,
      captura: comoFecha(x.captura),
      fuenteTc: x.fuenteTc,
      tcOC: x.tcOC,
      fuenteTcOC: x.fuenteTcOC,
      pesosOC: {
        formula: `${col.importe}${r}*${col.tcOC}${r}`,
        result: red(x.costo * x.cantidad * x.tcOC, 6),
      },
      saldo: x.saldo,
      devueltoOct: x.devueltoOct,
      herr: x.herramienta ? 'Sí' : 'No',
      enSuInv: siNo(x.enSuInventario),
      unidadEntrada: x.unidadEntrada,
      nota: x.nota,
      ubicDescripcion: x.ubicDescripcion,
      grupo: x.grupo,
      clasificacion: x.clasificacion,
    });
  });
  const ultimaFila = filas.existencias.length + 1;
  filaTotal(ws, {
    descripcion: 'Total (cambia con los filtros)',
    cantidad: subtotal(col.cantidad, ultimaFila),
    pesos: subtotal(col.pesos, ultimaFila),
    pesosOC: subtotal(col.pesosOC, ultimaFila),
  });
  ws.autoFilter = { from: 'A1', to: `${letra(cols.length)}${ultimaFila}` };

  // Sin costo.
  const wsc = wb.addWorksheet('Sin costo');
  const csc: Columna[] = [
    { t: 'Almacén', k: 'almacen', w: 13 },
    { t: 'Descripción del almacén', k: 'ubicDescripcion', w: 32 },
    { t: 'Grupo', k: 'grupo', w: 22 },
    { t: 'Parte', k: 'parte', w: 10 },
    { t: 'Descripción', k: 'descripcion', w: 48 },
    { t: 'Clasificación', k: 'clasificacion', w: 28 },
    { t: 'Almacén físico', k: 'fisico', w: 12 },
    { t: 'Cantidad', k: 'cantidad', w: 10, f: F.cant },
    { t: 'Unidad de medida', k: 'unidad', w: 9 },
    {
      t: 'Saldo del artículo en el almacén al corte',
      k: 'saldo',
      w: 11,
      f: F.cant,
    },
    { t: 'Motivo', k: 'motivo', w: 24 },
    { t: 'Cómo llegó al almacén', k: 'llego', w: 36 },
    { t: 'Nota', k: 'nota', w: 70 },
    { t: 'Herramienta', k: 'herr', w: 9 },
    { t: 'En su reporte de inventario (9-nov)', k: 'enSuInv', w: 10 },
  ];
  const csx = encabezado(wsc, csc);
  for (const x of filas.sinCosto)
    wsc.addRow({
      ...x,
      herr: x.herramienta ? 'Sí' : 'No',
      enSuInv: siNo(x.enSuInventario),
    });
  const us = filas.sinCosto.length + 1;
  filaTotal(wsc, {
    descripcion: 'Total (cambia con los filtros)',
    cantidad: subtotal(csx.cantidad, us),
  });
  wsc.autoFilter = { from: 'A1', to: `${letra(csc.length)}${us}` };

  // Devoluciones sin OT (el detalle). Sin la descarga de apoyo, el documento va como "Id del documento de uso", y las columnas que
  // quedarían vacías (descripción, observación) no van.
  const wd = wb.addWorksheet('Devoluciones sin OT');
  const cd: Columna[] = [
    { t: 'Fecha', k: 'fecha', w: 16, f: F.fecha },
    { t: 'Fecha de captura', k: 'captura', w: 16, f: F.fecha },
    {
      t: dt.conDocumentos ? 'Documento de uso' : 'Id del documento de uso',
      k: 'documento',
      w: 12,
    },
    { t: 'Descripción del documento', k: 'docDescripcion', w: 30 },
    { t: 'Almacén', k: 'almacen', w: 12 },
    { t: 'Anaquel', k: 'anaquel', w: 11 },
    { t: 'Parte', k: 'parte', w: 10 },
    { t: 'Descripción', k: 'descripcion', w: 44 },
    { t: 'Cantidad', k: 'cantidad', w: 10, f: F.cant },
    { t: 'Unidad de medida', k: 'unidad', w: 9 },
    { t: 'Costo en dólares (Maximo)', k: 'costoUSD', w: 13, f: F.pesos },
    { t: 'Importe en dólares (Maximo)', k: 'importeUSD', w: 14, f: F.pesos },
    { t: 'Costo de compra', k: 'costo', w: 13, f: F.pesos },
    { t: 'Moneda', k: 'moneda', w: 8 },
    { t: 'Tipo de cambio', k: 'tc', w: 10, f: F.tc },
    { t: 'Importe en pesos', k: 'pesos', w: 15, f: F.pesos },
    { t: 'Tipo de cambio de la OC', k: 'tcOC', w: 11, f: F.tc },
    {
      t: 'Importe en pesos con el tipo de cambio de la OC',
      k: 'pesosOC',
      w: 16,
      f: F.pesos,
    },
    { t: 'Con qué se valúa', k: 'como', w: 34 },
    { t: 'OC de la recepción', k: 'oc', w: 13 },
    { t: 'Observación de la línea', k: 'observacion', w: 34 },
    { t: 'Marcas', k: 'marcas', w: 44 },
  ].filter(
    (c) =>
      (c.k !== 'docDescripcion' || dt.lineasConDescripcion > 0) &&
      (c.k !== 'observacion' || dt.lineasConObservacion > 0),
  );
  const cdx = encabezado(wd, cd);
  d.lineas.forEach((x, i) => {
    const r = i + 2,
      val = x.costo !== null;
    wd.addRow({
      ...x,
      fecha: comoFecha(x.fecha),
      captura: comoFecha(x.captura),
      marcas: x.marcas.join('; '),
      importeUSD: {
        formula: `${cdx.costoUSD}${r}*${cdx.cantidad}${r}`,
        result: x.importeUSD,
      },
      pesos: val
        ? {
            formula: `${cdx.costo}${r}*${cdx.cantidad}${r}*${cdx.tc}${r}`,
            result: x.pesos,
          }
        : null,
      pesosOC: val
        ? {
            formula: `${cdx.costo}${r}*${cdx.cantidad}${r}*${cdx.tcOC}${r}`,
            result: x.pesosOC,
          }
        : null,
    });
  });
  const ud = d.lineas.length + 1;
  filaTotal(wd, {
    descripcion: 'Total (cambia con los filtros)',
    cantidad: subtotal(cdx.cantidad, ud),
    importeUSD: subtotal(cdx.importeUSD, ud),
    pesos: subtotal(cdx.pesos, ud),
    pesosOC: subtotal(cdx.pesosOC, ud),
  });
  wd.autoFilter = { from: 'A1', to: `${letra(cd.length)}${ud}` };

  // Devoluciones por artículo.
  const wa = wb.addWorksheet('Devoluciones por artículo');
  const ca: Columna[] = [
    { t: 'Parte', k: 'parte', w: 10 },
    { t: 'Descripción', k: 'descripcion', w: 44 },
    { t: 'Almacén', k: 'almacenes', w: 12 },
    { t: 'Líneas', k: 'lineas', w: 7 },
    { t: 'Unidades devueltas', k: 'devuelto', w: 10, f: F.cant },
    { t: 'Unidad de medida', k: 'unidad', w: 9 },
    { t: 'Primera devolución', k: 'primera', w: 12, f: F.dia },
    { t: 'Última devolución', k: 'ultimaDev', w: 12, f: F.dia },
    {
      t: 'Salió del almacén antes de la devolución (desde 2019)',
      k: 'salio',
      w: 13,
      f: F.cant,
    },
    { t: 'Salió en los 12 meses previos', k: 'salio12', w: 11, f: F.cant },
    {
      t: 'Última salida antes de la devolución',
      k: 'ultimaSalida',
      w: 12,
      f: F.dia,
    },
    { t: 'OT de la última salida', k: 'otUltima', w: 12 },
    { t: 'Almacén de la última salida', k: 'almacenUltima', w: 12 },
    {
      t: 'Saldo al corte en el almacén de la devolución',
      k: 'saldo',
      w: 11,
      f: F.cant,
    },
    {
      t: `Parte del saldo que regresó del ${desde} al corte`,
      k: 'regresoDelSaldo',
      w: 11,
      f: F.pct,
    },
    {
      t: 'Saldo al corte en otras ubicaciones',
      k: 'otras',
      w: 11,
      f: F.cant,
    },
    {
      t: 'Valor de lo devuelto a costo de compra (tipo de cambio del día)',
      k: 'pesos',
      w: 16,
      f: F.pesos,
    },
    { t: 'Con el tipo de cambio de la OC', k: 'pesosOC', w: 16, f: F.pesos },
    {
      t: 'Importe del artículo en el inventario al corte (tipo de cambio del día)',
      k: 'valorInventario',
      w: 16,
      f: F.pesos,
    },
    { t: 'Marcas', k: 'marcas', w: 48 },
  ];
  encabezado(wa, ca);
  for (const x of d.articulos)
    wa.addRow({
      ...x,
      primera: comoFecha(x.primera),
      ultimaDev: comoFecha(x.ultimaDev),
      ultimaSalida: comoFecha(x.ultimaSalida),
      marcas: x.marcas.join('; '),
    });
  wa.autoFilter = {
    from: 'A1',
    to: `${letra(ca.length)}${d.articulos.length + 1}`,
  };

  // Entradas.
  const we = wb.addWorksheet('Entradas');
  const ce: Columna[] = [
    { t: 'Parte', k: 'parte', w: 10 },
    { t: 'Descripción', k: 'descripcion', w: 44 },
    { t: 'Fecha', k: 'fecha', w: 16, f: F.fecha },
    { t: 'Fecha de captura', k: 'captura', w: 16, f: F.fecha },
    { t: 'Tipo', k: 'tipo', w: 18 },
    { t: 'OC', k: 'oc', w: 13 },
    { t: 'Almacén al que llegó', k: 'destino', w: 14 },
    { t: 'Salida directa', k: 'directa', w: 8 },
    { t: 'Costo', k: 'costo', w: 13, f: F.pesos },
    { t: 'Moneda', k: 'moneda', w: 8 },
    { t: 'Cantidad', k: 'cantidad', w: 10, f: F.cant },
    { t: 'Unidad de medida', k: 'unidad', w: 9 },
    { t: 'Importe en la moneda', k: 'importe', w: 15, f: F.pesos },
    { t: 'Tipo de cambio', k: 'tc', w: 10, f: F.tc },
    { t: 'Importe en pesos', k: 'pesos', w: 16, f: F.pesos },
    { t: 'Tipo de cambio de la OC', k: 'tcOC', w: 11, f: F.tc },
    { t: 'Queda al corte', k: 'queda', w: 10, f: F.cant },
    { t: 'Dónde queda', k: 'donde', w: 26 },
    { t: 'Unidad de la entrada', k: 'unidadEntrada', w: 9 },
  ];
  const c2 = encabezado(we, ce);
  filas.entradas.forEach((x, i) => {
    const r = i + 2;
    we.addRow({
      ...x,
      fecha: comoFecha(x.fecha),
      captura: comoFecha(x.captura),
      directa: x.directa ? 'Sí' : 'No',
      importe: {
        formula: `${c2.costo}${r}*${c2.cantidad}${r}`,
        result: red(x.costo * x.cantidad, 6),
      },
      pesos: {
        formula: `${c2.importe}${r}*${c2.tc}${r}`,
        result: red(x.costo * x.cantidad * x.tc, 6),
      },
    });
  });
  we.autoFilter = {
    from: 'A1',
    to: `${letra(ce.length)}${filas.entradas.length + 1}`,
  };

  // Salidas.
  const wsal = wb.addWorksheet('Salidas');
  const cs: Columna[] = [
    { t: 'Parte', k: 'parte', w: 10 },
    { t: 'Descripción', k: 'descripcion', w: 44 },
    { t: 'Fecha', k: 'fecha', w: 16, f: F.fecha },
    { t: 'Fecha de captura', k: 'captura', w: 16, f: F.fecha },
    { t: 'Tipo', k: 'tipo', w: 22 },
    { t: 'Almacén', k: 'almacen', w: 12 },
    { t: 'Cantidad', k: 'cantidad', w: 10, f: F.cant },
    { t: 'Costo en dólares (Maximo)', k: 'costoUSD', w: 13, f: F.pesos },
    { t: 'Importe en dólares', k: 'importeUSD', w: 14, f: F.pesos },
    { t: 'Tipo de cambio', k: 'tc', w: 10, f: F.tc },
    { t: 'Importe en pesos', k: 'pesos', w: 15, f: F.pesos },
    { t: 'Orden de trabajo', k: 'ot', w: 12 },
  ];
  const c3 = encabezado(wsal, cs);
  filas.salidas.forEach((x, i) => {
    const r = i + 2;
    wsal.addRow({
      ...x,
      fecha: comoFecha(x.fecha),
      captura: comoFecha(x.captura),
      importeUSD: {
        formula: `${c3.costoUSD}${r}*${c3.cantidad}${r}`,
        result: red(x.costoUSD * x.cantidad, 6),
      },
      pesos: {
        formula: `${c3.importeUSD}${r}*${c3.tc}${r}`,
        result: red(x.costoUSD * x.cantidad * x.tc, 6),
      },
    });
  });
  wsal.autoFilter = {
    from: 'A1',
    to: `${letra(cs.length)}${filas.salidas.length + 1}`,
  };

  // Saldos negativos (solo si el cálculo deja alguno a ese momento).
  if (filas.negativos.length) {
    const wn = wb.addWorksheet('Saldos negativos');
    const cn: Columna[] = [
      { t: 'Almacén', k: 'almacen', w: 13 },
      { t: 'Descripción del almacén', k: 'ubicDescripcion', w: 32 },
      { t: 'Grupo', k: 'grupo', w: 22 },
      { t: 'Parte', k: 'parte', w: 10 },
      { t: 'Descripción', k: 'descripcion', w: 48 },
      { t: 'Saldo calculado al corte', k: 'saldo', w: 12, f: F.cant },
      { t: 'Unidad de medida', k: 'unidad', w: 9 },
    ];
    encabezado(wn, cn);
    for (const x of filas.negativos) {
      const u = m.ubicaciones.get(x.loc);
      wn.addRow({
        almacen: x.loc,
        ubicDescripcion: (u?.DESCRIPTION ?? '').trim(),
        grupo: m.grupoDe(x.loc),
        parte: x.art,
        descripcion: x.descripcion,
        saldo: x.saldo,
        unidad: x.unidad,
      });
    }
    wn.autoFilter = {
      from: 'A1',
      to: `${letra(cn.length)}${filas.negativos.length + 1}`,
    };
  }

  // Notas.
  const wn = wb.addWorksheet('Notas');
  wn.columns = [{ width: 30 }, { width: 120 }];
  for (const [a, b] of notasConsulta(base, m, filas, calculadoEn)) {
    const r = wn.addRow([a, b]);
    r.alignment = { wrapText: true, vertical: 'top' };
    if (a && !b) r.font = { bold: true, color: { argb: AZUL }, size: 12 };
    else r.getCell(1).font = { bold: true };
  }
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
