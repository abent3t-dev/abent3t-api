/**
 * Almacén — el texto de la hoja "Notas" de una consulta (y de "Cómo se
 * calculó" en la página): para el equipo de Henry, sin tecnicismos de más.
 * Sale de las notas de la versión 2 del reporte (documentation/
 * inventario_henry/reporte.js), sin lo que solo aplica al corte del 9-nov (la
 * conciliación con su FIFO y la comparación con la versión 1), y dice que es
 * una consulta calculada en la plataforma, sin revisar contra un reporte de
 * Contabilidad de esa fecha.
 */
import type { Base } from './base';
import { agrupa, CENTRAL, red, type Modelo } from './calculo';
import { MARCAS } from './devoluciones';
import { dia, mesAnio, ORIGEN, SIN_ENTRADA, type Filas } from './reporte';

const MESES_LARGOS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** '2026-10-05T15:50:00' → '3:50 p. m.' */
export function hora12(f: string): string {
  const h = Number(f.slice(11, 13));
  return `${h % 12 || 12}:${f.slice(14, 16)} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** '2026-10-05T15:50:00' → '5 de octubre de 2026 a las 3:50 p. m.' */
export function fechaLarga(f: string): string {
  return `${Number(f.slice(8, 10))} de ${MESES_LARGOS[Number(f.slice(5, 7)) - 1]} de ${f.slice(0, 4)} a las ${hora12(f)}`;
}

/** $1,234.56 */
export const fmt = (x: number) =>
  `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const mil = (x: number) => x.toLocaleString('en-US');

export function notasConsulta(
  base: Base,
  m: Modelo,
  filas: Filas,
  calculadoEn: string,
): [string, string][] {
  const ex = filas.existencias,
    sc = filas.sinCosto,
    d = filas.dev,
    dt = d.totales;
  const pesos = (x: { costo: number; cantidad: number; tc: number }) =>
    x.costo * x.cantidad * x.tc;
  const pesosOC = (x: { costo: number; cantidad: number; tcOC: number }) =>
    x.costo * x.cantidad * x.tcOC;
  const sumaQ = (l: { cantidad: number }[]) =>
    red(
      l.reduce((s, x) => s + x.cantidad, 0),
      2,
    );
  const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
  const exC = ex.filter((x) => x.almacen === CENTRAL),
    scC = sc.filter((x) => x.almacen === CENTRAL);
  const ub = filas.ubicaciones,
    grupos = (g: string) => ub.filter((u) => u.grupo === g);
  const otraUnidad = ex.filter((x) => /sin factor de conversión/.test(x.nota));
  const recepciones = base.t.MATRECTRANS.filter(
    (r) => r.ISSUETYPE === 'RECEIPT',
  );
  const primeraFecha = recepciones
    .map((r) => r.ACTUALDATE)
    .filter(Boolean)
    .sort()[0];
  const primerX2 = recepciones
    .filter((r) => r.CURRENCYCODE !== 'MXN' && r.EXCHANGERATE2 > 1)
    .map((r) => r.ACTUALDATE)
    .sort()[0];
  const respaldoOC = ex.filter(
    (x) => x.moneda !== 'MXN' && !/^Maximo/.test(x.fuenteTcOC),
  );
  const herrCentral = new Set(
    [...exC, ...scC]
      .filter((x) => x.herramienta && !x.enSuInventario)
      .map((x) => x.parte),
  ).size;
  const porOrigen = Object.values(ORIGEN)
    .filter((o) => o !== SIN_ENTRADA)
    .map((o) => [o, ex.filter((x) => x.origen === o)] as const)
    .filter(([, l]) => l.length);
  const porMotivo = [...agrupa(sc, (x) => x.motivo)]
    .map(
      ([k, l]) =>
        `${k}: ${mil(l.length)} artículos-almacén, ${mil(sumaQ(l))} unidades`,
    )
    .join('; ');
  const sinTop = [...agrupa(sc, (x) => x.almacen)]
    .map(([k, l]) => [k, sumaQ(l)] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k, q]) => `${k} (${mil(q)})`)
    .join(', ');
  const llego = (re: RegExp) => sc.filter((x) => re.test(x.llego)).length;
  // Fuera de CENTRAL: qué parte de lo que va sin costo entró por altas y ajustes de conteo, y cómo llegó lo de las cajas de herramientas.
  const fuera = sc.filter((x) => x.almacen !== CENTRAL);
  const porAltas = fuera.filter((x) => /alta|ajuste/.test(x.llego));
  const cajas = fuera.filter((x) => x.grupo === 'Cajas de herramientas');
  const cajasTraslado = cajas.filter((x) => /traslado/.test(x.llego));
  const sinExplicar = sc.filter((x) => !x.llego).length;
  const almacenesReales = ub.filter(
    (u) => u.grupo !== 'Zona de recepción',
  ).length;
  const conZona = ub.some((u) => u.grupo === 'Zona de recepción');
  const conClase = [...ex, ...sc].filter((x) => x.clasificacion).length,
    totFilas = ex.length + sc.length;
  const { inicio, fin } = base.fuente;
  const neg = filas.negativos;
  const total = red(
    ex.reduce((s, x) => s + pesos(x), 0),
    2,
  );
  const totalOC = red(
    ex.reduce((s, x) => s + pesosOC(x), 0),
    2,
  );
  const lista = (l: string[], max: number) =>
    l.length <= max
      ? l.join(', ')
      : `${l.slice(0, max).join(', ')} y ${mil(l.length - max)} más`;
  const desde = dia(filas.desde);
  const conAlmacenes = (g: string) =>
    grupos(g)
      .map((u) => u.clave)
      .join(', ');

  return [
    ['Inventario al corte, calculado en la plataforma', ''],
    [
      'Qué es',
      `El inventario de todos los almacenes de Maximo al ${fechaLarga(filas.corte)}, calculado en la plataforma el ${dia(calculadoEn)} con las mismas reglas que la versión 2 del reporte que se entregó a Contabilidad (corte del 9 de noviembre de 2026 a las 8:00 a. m.). A diferencia de ese reporte, no se ha revisado contra un reporte de Contabilidad de esta fecha.`,
    ],
    [
      'Corte',
      `${fechaLarga(filas.corte)}: cuenta todo lo que en Maximo tiene fecha real (ACTUALDATE) hasta ese momento. Las transferencias entre almacenes cuentan por su fecha de captura, porque su fecha real es la de la recepción; los ajustes, que no tienen fecha real, también por la de captura.`,
    ],
    [
      'Fuente',
      `Maximo de Abent 3T, leído el ${dia(inicio)} de ${inicio.slice(11, 16)} a ${fin.slice(11, 16)} (hora de México), sin movimientos durante la lectura. El saldo al corte es el de esa lectura menos lo que pasó después del corte. La primera recepción es del ${dia(primeraFecha)}. Se puede consultar del ${dia(base.consulta.desde)} al ${fechaLarga(base.consulta.hasta)}: lo de después de la lectura no está en la plataforma hasta que se cargue otra.${base.apoyo ? ` El ${dia(base.apoyo.inicio)} se leyeron además la clasificación de Maximo y los documentos de uso de las devoluciones.` : ''}`,
    ],
    [
      'Almacenes',
      `Todos los que tienen saldo al corte: ${grupos('CENTRAL').length ? 'CENTRAL; ' : ''}${grupos('Almacenes y contenedores').length} almacenes y contenedores (${conAlmacenes('Almacenes y contenedores')}); y ${grupos('Cajas de herramientas').length} cajas de herramientas de personal (en Maximo, ubicaciones de tipo LABOR: ${conAlmacenes('Cajas de herramientas')}).${conZona ? ' Además, lo que al corte seguía en la zona de recepción, recibido y sin pasar a un almacén.' : ''}${herrCentral ? ` En CENTRAL van ${mil(herrCentral)} herramientas que su reporte de inventario del 9-nov no trae;` : ''} todas las herramientas van marcadas en la columna "Herramienta".`,
    ],
    ...(neg.length
      ? ([
          [
            'Saldos negativos del cálculo',
            `A ese momento, el cálculo deja ${mil(neg.length)} ${neg.length === 1 ? 'artículo-almacén' : 'artículos-almacén'} con saldo negativo. El saldo se calcula desde la lectura de Maximo hacia atrás, y casi siempre es una salida capturada días o meses después con una fecha real anterior a la llegada del material. No entran en el reporte; van en la hoja "Saldos negativos" para revisarlos.`,
          ],
        ] as [string, string][])
      : []),
    ['', ''],
    [
      'Hoja "Resumen"',
      'Por almacén y por grupo: artículos, unidades, el importe con los dos tipos de cambio y lo que va sin costo. Abajo, el resumen de las devoluciones sin orden de trabajo: por día, por documento de uso y por mes desde 2019.',
    ],
    ['', ''],
    ['Hoja "Existencias al corte"', ''],
    [
      'Qué es',
      'Una fila por lo que queda de cada entrada en cada almacén al corte, como su reporte FIFO, pero completo, al corte y con el tipo de cambio de cada entrada. Aquí va solo lo que tiene costo; lo demás va en la hoja "Sin costo". Lo de las dos hojas, por artículo y almacén, suma su saldo al corte en ese almacén.',
    ],
    [
      'Parte, Descripción, Almacén y Almacén físico',
      'En CENTRAL, la descripción y el almacén físico son los de su reporte "INVENTARIO AL CORTE" del 9-nov; fuera de CENTRAL, y para lo que no está en ese reporte, salen de Maximo. El almacén físico es el campo propio PHYSSTORELOC del inventario, no el anaquel (INVBALANCES.BINNUM). "En su reporte de inventario (9-nov)" dice si el artículo de CENTRAL está en ese reporte.',
    ],
    [
      'Descripción del almacén y Grupo',
      'La descripción de cada almacén en Maximo. Grupo: CENTRAL, almacenes y contenedores, cajas de herramientas o zona de recepción.',
    ],
    [
      'Clasificación',
      `La de su reporte de inventario del 9-nov; para lo que no está en él, la de la clase del artículo en Maximo${base.apoyo ? '' : ' (la de otro artículo de su reporte con la misma clase)'}, y "HERRAMIENTAS" para las herramientas sin clase. La traen ${mil(conClase)} de ${mil(totFilas)} filas de las dos hojas.`,
    ],
    [
      'Costo y Moneda',
      'El costo unitario de la entrada en su moneda original (CURRENCYUNITCOST), por unidad de despacho. Es el precio de la orden de compra: los ajustes de costo que llegan después con la factura (líneas INVOICE, con cantidad 0) no se suman, igual que en su FIFO.',
    ],
    [
      'Cantidad y Unidad de medida',
      `Lo que queda de esa entrada al corte, en la unidad de despacho del almacén; la unidad en que se recibió va en "Unidad de la entrada". Cuando la entrada trae factor de conversión (por ejemplo, TOTE o PAQUETE), Maximo ya guarda la cantidad y el costo en la unidad de despacho.${
        otraUnidad.length
          ? ` En ${mil(otraUnidad.length)} filas la entrada viene en otra unidad sin factor (por ejemplo, ${otraUnidad
              .slice(0, 2)
              .map(
                (x) =>
                  `el ${x.parte} se recibió en ${x.unidadEntrada} y el almacén lo cuenta en ${x.unidad}`,
              )
              .join(
                ', y ',
              )}): Maximo sumó la cantidad tal cual, y van con nota para revisarlas en el conteo.`
          : ''
      }`,
    ],
    [
      'Fecha',
      'La fecha y hora real de la entrada (ACTUALDATE). Su reporte FIFO muestra la de captura (TRANSDATE), que en algunas entradas es unos días después; va en "Fecha de captura".',
    ],
    [
      'Tipo de cambio',
      'A pesos, el del día de la entrada según la tabla de tipos de cambio de Maximo (EXCHANGE), que tiene datos desde 2018; antes de 2024 solo hay días hábiles y se usa el último publicado. En pesos vale 1; los euros pasan directo a pesos.',
    ],
    ...(m.tcDescartados.length
      ? ([
          [
            'Tipos de cambio que no se usan',
            `En la tabla de Maximo hay ${m.tcDescartados.length} renglones capturados al revés: ${m.tcDescartados.map((e) => `${e.CURRENCYCODE} a ${e.CURRENCYCODETO} del ${dia(e.ACTIVEDATE)} = ${e.EXCHANGERATE}`).join(' y ')}. En esos días se usa el último tipo de cambio publicado antes.`,
          ],
        ] as [string, string][])
      : []),
    [
      'Tipo de cambio de la OC',
      `El que Maximo guarda en la entrada para pasarla a pesos (EXCHANGERATE2). Es el de la orden de compra, no el del día de la entrada. Empezó el ${dia(primerX2)}. En las entradas anteriores, y en algunas posteriores que no lo traen (${mil(respaldoOC.length)} filas en dólares o euros de este reporte), se toma el de la OC si lo tiene o, si no, el del día de su fecha de cambio; la columna de al lado dice de dónde sale. Van los dos importes, cada uno en su columna.`,
    ],
    [
      'Cómo se calcula lo que queda',
      'Con la lógica de su reporte FIFO: el saldo al corte de cada artículo se cubre con sus recepciones de la más reciente a la más antigua, y la última que se toma puede quedar parcial. A diferencia de su FIFO: (1) no cuentan las recepciones de salida directa, que se entregaron a una orden de trabajo sin pasar por el almacén; (2) se restan las devoluciones al proveedor y las cancelaciones; (3) en cada almacén cuentan primero las recepciones que llegaron a él (directo o con traslados desde otros almacenes); las que llegaron a otro almacén solo se usan al final, si no alcanzan (ver abajo).',
    ],
    [
      'Varios almacenes',
      'CENTRAL va primero. Después, las cajas de herramientas, que reciben lo que se traslada, y al final los almacenes y contenedores. Una recepción puede quedar repartida entre almacenes cuando se trasladó (por ejemplo, parte en CONT-1 y parte en CENTRAL), pero nunca se cuenta por más de lo que entró: lo que toma un almacén ya no lo toma otro.',
    ],
    [
      'Lo que las recepciones no alcanzan a cubrir',
      'Primero, las devoluciones a ese almacén, valuadas con la recepción de la que salieron o, si no está ligada, con la del mismo costo en dólares o, si no hay, con la más reciente del artículo. Después, las recepciones de salida directa cuyo material entró después al almacén con un ajuste, hasta lo que entró con ese ajuste, y al final las que llegaron a otro almacén, por lo que les quede. Lo que aún falta va en la hoja "Sin costo". La columna "Origen" dice de dónde sale cada fila y "Nota" lo explica.',
    ],
    [
      'Recepciones y piezas que regresaron',
      `Como en su FIFO, el saldo se cubre primero con las recepciones del artículo aunque físicamente algunas piezas hayan regresado de una orden de trabajo o entrado por un ajuste: así quedan valuadas a su costo de compra. La columna de unidades que regresaron cuenta todas las devoluciones del artículo a ese almacén desde el ${desde} (el día 1 del mes anterior al corte).`,
    ],
    ['', ''],
    ['Hoja "Sin costo"', ''],
    [
      'Qué es',
      `Lo que no tiene una entrada con costo en Maximo, por artículo y almacén, sin asignarle costo: ${mil(sc.length)} artículos-almacén y ${mil(sumaQ(sc))} unidades. En CENTRAL son ${mil(scC.length)} artículos y ${mil(sumaQ(scC))} unidades.`,
    ],
    [
      'Por qué no tiene costo',
      `${porMotivo || 'Nada va sin costo'}. "Sin compras en Maximo": el artículo no tiene ninguna recepción. "Solo compras de salida directa": sus recepciones se entregaron a una orden de trabajo sin pasar por un almacén. "Sus compras no alcanzan": sus recepciones ya cubren su saldo en este u otros almacenes. "Devolución en 0": regresó al almacén con costo 0 y el artículo no tiene recepciones.`,
    ],
    [
      'Cómo llegó al almacén',
      `La columna dice cómo entró ese saldo en Maximo: con el alta del artículo con saldo (${mil(llego(/alta/))}), con ajustes de conteo (${mil(llego(/ajuste/))}), por traslado desde otro almacén (${mil(llego(/traslado/))}) o por el movimiento de un activo rotativo (${mil(llego(/activo/))}); puede ser más de una. ${sinExplicar ? `En ${mil(sinExplicar)} Maximo no tiene un movimiento que explique ese saldo.` : 'Todos tienen al menos uno de esos movimientos en Maximo.'}`,
    ],
    [
      'Dónde se concentra',
      `${sinTop || 'No hay'}.${fuera.length ? ` Fuera de CENTRAL, el ${pct(sumaQ(porAltas), sumaQ(fuera))} % de las unidades sin costo (el ${pct(porAltas.length, fuera.length)} % de los artículos-almacén) entró a Maximo por altas y ajustes de conteo, no por compras, así que Maximo no tiene su costo de compra.` : ''}${cajas.length ? ` ${cajasTraslado.length === cajas.length ? `Todo lo de las cajas de herramientas (${mil(cajas.length)} artículos-almacén) llegó` : `En las cajas de herramientas, ${mil(cajasTraslado.length)} de ${mil(cajas.length)} artículos-almacén llegaron`} por traslados desde almacenes donde tampoco tenía costo.` : ''}`,
    ],
    ['', ''],
    ['Hojas "Devoluciones sin OT" y "Devoluciones por artículo"', ''],
    [
      'Qué son',
      `Las devoluciones al almacén sin orden de trabajo y sin salida ligada, del ${desde} al corte (el día 1 del mes anterior al corte; en el reporte del 9-nov, desde el 1-oct-2026), de todos los almacenes${dt.lineas ? `: ${mil(dt.lineas)} líneas, ${mil(dt.unidades)} unidades, ${mil(dt.articulos)} artículos y ${mil(dt.documentos)} documentos de uso de Maximo. En CENTRAL son ${mil(dt.centralLineas)} líneas y ${mil(dt.centralUnidades)} unidades. La primera hoja trae cada línea; la segunda, un renglón por artículo` : ': en ese periodo no hubo ninguna, así que las dos hojas van vacías'}. Las devoluciones sin almacén no entran: son devoluciones al proveedor de compras de salida directa.`,
    ],
    [
      'Cuándo',
      `${dt.primeraFecha && dt.antes ? `De ${mesAnio(dt.primeraFecha)} (la primera) al ${desde} hubo ${mil(dt.antes)} devoluciones sin orden de trabajo ni salida ligada en total; ` : `Antes del ${desde} no hubo devoluciones sin orden de trabajo ni salida ligada; `}en el periodo, ${mil(dt.lineas)}. No entran las devoluciones sin orden de trabajo que sí tienen su salida ligada, porque ya se sabe de qué salida vienen (${dt.conSalidaLigada ? `${mil(dt.conSalidaLigada)} en el periodo` : 'ninguna en el periodo'}; ${mil(dt.conSalidaLigadaAntes)} antes).${
        d.porDia.length
          ? ` Los días con más: ${d.porDia
              .slice()
              .sort((a, b) => b.lineas - a.lineas)
              .slice(0, 3)
              .map((x) => `${dia(x.dia)} (${x.lineas})`)
              .join(', ')}.`
          : ''
      } La serie por mes está en la hoja "Resumen".`,
    ],
    [
      'Cómo se valúan',
      `A costo de compra, igual que en la hoja de existencias: con la recepción de la que salió o, si no está ligada, con la del mismo costo en dólares o la más reciente del artículo, con los dos tipos de cambio. Al lado va lo que les puso Maximo, en dólares${dt.lineas ? `: ${mil(dt.costoCero)} ${dt.costoCero === 1 ? 'línea tiene' : 'líneas tienen'} costo 0.` : '.'}${dt.pesos > 0 ? ` De los ${fmt(red(dt.pesos, 2))} a costo de compra, ${fmt(red(dt.pesosCostoCero, 2))} (el ${pct(dt.pesosCostoCero, dt.pesos)} %) son de esas líneas en 0: no es un costo que diga Maximo, sino el de una recepción del artículo.` : ''}`,
    ],
    [
      'Marcas',
      `Por artículo: "${MARCAS.nunca}" (no hay salidas del almacén antes de la devolución: ${dt.porMarca[MARCAS.nunca]}); "${MARCAS.mas}" (${dt.porMarca[MARCAS.mas]}); "${MARCAS.cero}" (${dt.porMarca[MARCAS.cero]}); "${MARCAS.otra}" (${dt.porMarca[MARCAS.otra]}). Las salidas que se comparan son las del almacén a órdenes de trabajo y otros destinos, de cualquier almacén, desde 2019.`,
    ],
    dt.conDocumentos
      ? [
          'Documento de uso',
          `El número del documento de uso de Maximo con el que se capturó la devolución (INVUSE), con su descripción; la observación de cada línea viene de INVUSELINE o, si no trae, de la nota del movimiento (MEMO). Las líneas de un mismo documento se capturaron juntas.${dt.lineasConObservacion ? '' : ' Ninguna línea trae observación.'}`,
        ]
      : [
          'Id del documento de uso',
          `El identificador interno del documento de uso de Maximo con el que se capturó la devolución (INVUSEID). No es el número que se ve en Maximo, así que no sirve para buscarlo ahí: sirve para ver qué líneas se capturaron juntas.${dt.lineasConObservacion ? ' La observación de cada línea es la nota de su movimiento en Maximo (MEMO).' : dt.lineas ? ` Ninguna de las ${mil(dt.lineas)} líneas trae nota en su movimiento de Maximo (MEMO).` : ''}`,
        ],
    [
      'Lo que Maximo no dice',
      'Si el material es nuevo o usado, y si las piezas ya estaban físicamente en el almacén: eso lo confirma el conteo físico. Tampoco se incluye quién capturó o devolvió (no se usan campos de personas).',
    ],
    ['', ''],
    ['Resumen al corte', ''],
    [
      'Artículos con saldo',
      `${mil(new Set([...ex, ...sc].map((x) => x.parte)).size)} artículos distintos en ${mil(almacenesReales)} almacenes${conZona ? ' y la zona de recepción' : ''} (${mil(new Set([...ex, ...sc].map((x) => `${x.almacen}|${x.parte}`)).size)} artículos-almacén), con ${mil(sumaQ([...ex, ...sc]))} unidades. En CENTRAL, ${mil(new Set([...exC, ...scC].map((x) => x.parte)).size)} artículos con ${mil(sumaQ([...exC, ...scC]))} unidades.`,
    ],
    ...porOrigen.map(([o, l]): [string, string] => [
      o,
      `${mil(l.length)} filas, ${mil(sumaQ(l))} unidades, ${fmt(l.reduce((s, x) => s + pesos(x), 0))}.`,
    ]),
    [
      'Importe en pesos',
      `${fmt(total)} con el tipo de cambio del día de cada entrada; ${fmt(totalOC)} con el de la OC. En CENTRAL, ${fmt(
        red(
          exC.reduce((s, x) => s + pesos(x), 0),
          2,
        ),
      )} y ${fmt(
        red(
          exC.reduce((s, x) => s + pesosOC(x), 0),
          2,
        ),
      )}.`,
    ],
    [
      'Sin costo',
      `${mil(sc.length)} artículos-almacén, ${mil(sumaQ(sc))} unidades, en la hoja "Sin costo".${
        scC.length
          ? ` En CENTRAL: ${lista(
              scC.map((x) => x.parte),
              20,
            )}.`
          : ''
      }`,
    ],
    ['', ''],
    [
      'Hoja "Entradas"',
      'Todas las recepciones hasta el corte, de todos los artículos y almacenes, desde 2019, con sus devoluciones al proveedor y cancelaciones (en negativo). "Queda al corte" dice cuánto de cada una está en la hoja de existencias y "Dónde queda", en qué almacenes. Las de salida directa van marcadas. Las compras sin número de artículo (servicios y material directo a una orden de trabajo) van sin parte y con su propia descripción.',
    ],
    [
      'Hoja "Salidas"',
      'Las salidas y devoluciones al almacén hasta el corte, de todos los almacenes, como las valúa Maximo: su costo en dólares y en pesos al tipo de cambio que guarda Maximo en la salida o, si no lo guarda, el del día. "Salida directa de una recepción" va cuando la recepción ligada es de salida directa; las devoluciones de compras de salida directa al proveedor, que no pasan por un almacén, van como tales.',
    ],
    ...(neg.length
      ? ([
          [
            'Hoja "Saldos negativos"',
            'Los artículos-almacén que el cálculo deja en negativo al corte, con su saldo. No entran en las existencias ni en lo que va sin costo: el saldo se cuenta desde la lectura de Maximo hacia atrás, y una salida con fecha real anterior a la llegada del material lo deja negativo hasta que llega.',
          ],
        ] as [string, string][])
      : []),
    ['', ''],
    [
      'Cambios contra la versión 2 del 9-nov',
      'El cálculo es el mismo. Para consultar otras fechas se corrigió cómo se cuentan algunos movimientos de Maximo que en el corte del 9-nov no pesaban: los traslados repetidos por pieza de un activo rotativo, una cancelación de una recepción que seguía en la zona de recepción, los movimientos sin almacén de las compras de salida directa y lo que seguía en la zona de recepción. Además, las devoluciones sin almacén (al proveedor, de compras de salida directa) ya no cuentan como devoluciones al almacén sin orden de trabajo: de 2020 a 2024 eran 31. Al 9 de noviembre de 2026 a las 8:00 a. m. da las mismas existencias, lo mismo sin costo y las mismas devoluciones que el reporte entregado.',
    ],
  ];
}
