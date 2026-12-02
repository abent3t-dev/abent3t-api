/**
 * Pedido de Ingrid (2026-12-01): la descripción de cada OC en Órdenes SAP,
 * como la «Descripción» de Órdenes Maximo. La OC de SAP no trae un campo de
 * descripción; se arma así:
 *  - migrada de Maximo (ligada a su PO por NumAtCard o por los
 *    Comentarios): la descripción de su PO allá;
 *  - capturada en SAP: sus Comentarios, que es donde Compras escribe qué se
 *    compra, sin el texto que agrega SAP («Basado en Solicitud de compra
 *    N.», a veces cortado en el límite de 254 caracteres) ni la referencia
 *    con que empiezan algunas («Basado en PO104913…», «ESTE PEDIDO
 *    CORRESPONDE A LA PO …»);
 *  - si el comentario queda vacío o solo trae referencias a una PO o a otro
 *    pedido («PO104954 - No Migro»), la descripción de su primera línea.
 * Función pura: el service trae los tres textos.
 */

export type SapPoDescriptionSource = 'maximo' | 'comentarios' | 'linea';

export interface SapPoDescription {
  description: string | null;
  source: SapPoDescriptionSource | null;
}

/** Lo que agrega SAP al copiar de una solicitud de pedido. */
const TEXTO_DE_SAP =
  /basado en solicitud(?:es)? de compra(?:\s*\d+(?:\s*(?:,|y)\s*\d+)*)?\.?/giu;
const TEXTO_DE_SAP_MINUSCULAS = 'basado en solicitud de compra';
/** SAP guarda hasta 254 caracteres: desde aquí el final puede venir cortado. */
const LARGO_CORTADO = 250;

/** Una PO u OC por número: PO104954, OC 1234, «PO PO104954». */
const PO = String.raw`\b(?:po|oc)\s*-?\s*(?:po\s*)?\d{4,}`;
/** Lo que suele ir antes de esa referencia. */
const ANTES = String.raw`(?:este pedido corresponde a la|basad[oa] en(?:\s+(?:la|el|en))*(?:\s+(?:pedidos?|orden(?:es)? de compra))?|pedido basado en|sap)`;
/** «No migró», «NO MIGRO DE MÁXIMO», «No migró PO a SAP» (y «No Mjgro»). */
const NO_MIGRO = String.raw`\bno\s+m[ij]gr[oó](?:\s+(?:la\s+)?(?:po\s+)?(?:a|de|en)\s+(?:sap|m[aá]ximo))?`;
/** Otro pedido por número: «Basado en el pedido 1234 del 2024». */
const PEDIDO = String.raw`(?:basad[oa] en(?:\s+(?:la|el|en))*|pedido basado en)\s+(?:(?:pedidos?|po|oc)\s+)?\d{3,}(?:\s+del?(?:\s+año)?\s+\d{4})?`;

/** La referencia con que empieza el comentario (se quita para mostrarlo). */
const REFERENCIA_AL_INICIO = new RegExp(
  String.raw`^(?:(?:${ANTES}\s*)?${PO}|${PEDIDO})(?:\s*[-/]?\s*${NO_MIGRO})?[\s\-/.,:;]*`,
  'iu',
);
/** Toda referencia, para saber si queda algo más que referencias. */
const REFERENCIAS = new RegExp(`${PO}|${PEDIDO}|${NO_MIGRO}`, 'giu');

/** Palabras que acompañan a las referencias (sin acentos, en minúsculas). */
const PALABRAS_DE_REFERENCIA = new Set([
  'a',
  'al',
  'ano',
  'basada',
  'basado',
  'compra',
  'corresponde',
  'de',
  'del',
  'el',
  'en',
  'este',
  'historica',
  'historico',
  'la',
  'las',
  'los',
  'maximo',
  'migro',
  'mjgro',
  'no',
  'oc',
  'orden',
  'ordenes',
  'pedido',
  'pedidos',
  'po',
  'sap',
  'y',
]);

/** Espacios, saltos de línea (SAP guarda \r) y tabuladores → un espacio. */
const espacios = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Un texto vacío o solo de espacios cuenta como sin texto. */
const conTexto = (text: string | null | undefined) =>
  text ? espacios(text) || null : null;

/** Si después de quitar las referencias no queda ninguna palabra propia. */
function soloReferencias(text: string): boolean {
  const palabras =
    text
      .replace(REFERENCIAS, ' ')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/\p{L}{2,}/gu) ?? [];
  return palabras.every((p) => PALABRAS_DE_REFERENCIA.has(p));
}

/** Quita el «Basado en Solicitud de com…» que SAP dejó cortado al final. */
function sinTextoDeSapCortado(text: string): string {
  const inicio = text.toLowerCase().lastIndexOf('basado');
  if (inicio < 0) return text;
  const cola = text.slice(inicio).toLowerCase().trimEnd();
  return TEXTO_DE_SAP_MINUSCULAS.startsWith(cola)
    ? text.slice(0, inicio)
    : text;
}

/**
 * Los Comentarios de la OC sin lo que agrega SAP ni la referencia del
 * principio; null si no queda texto propio.
 */
export function cleanSapComments(comments: string | null): string | null {
  if (!comments) return null;
  let text = espacios(comments).replace(/^["“”'´`]+|["“”'´`]+$/g, '');
  text = text.replace(TEXTO_DE_SAP, ' ');
  if (comments.length >= LARGO_CORTADO) text = sinTextoDeSapCortado(text);
  text = espacios(text).replace(REFERENCIA_AL_INICIO, '');
  text = espacios(text).replace(/^[-–—/.,:;\s]+|[-–—/,:;\s]+$/g, '');
  if (!text || soloReferencias(text)) return null;
  return text;
}

/** La descripción de la OC y de dónde salió. */
export function sapPoDescription(input: {
  /** La de su PO de Maximo (solo la migrada que existe allá). */
  maximoDescription: string | null;
  comments: string | null;
  /** La de su primera línea con descripción (ItemDescription). */
  firstLine: string | null;
}): SapPoDescription {
  const maximo = conTexto(input.maximoDescription);
  if (maximo) return { description: maximo, source: 'maximo' };
  const comentario = cleanSapComments(input.comments);
  if (comentario) return { description: comentario, source: 'comentarios' };
  const linea = conTexto(input.firstLine);
  if (linea) return { description: linea, source: 'linea' };
  return { description: null, source: null };
}
