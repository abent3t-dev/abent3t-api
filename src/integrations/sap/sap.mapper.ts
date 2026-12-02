import { createHash } from 'node:crypto';
import {
  SapApprovalCatalogs,
  SapApprovalLineDto,
  SapApprovalRequestDto,
  SapBusinessPartnerDto,
  SapDocumentLineDto,
  SapPurchaseOrderDto,
  SapPurchaseRequestDto,
} from './dto/sap-document.dto';
import {
  SapRawApprovalLine,
  SapRawApprovalRequest,
  SapRawBusinessPartner,
  SapRawDocumentLine,
  SapRawPurchaseOrder,
  SapRawPurchaseRequest,
} from './dto/sap-raw.types';
import { SapMappingError } from './sap.errors';

/**
 * Mapper puro crudo → canónico de la integración SAP (Fase INT-4). Sin I/O,
 * sin Nest: funciones deterministas testeables en aislamiento (mismo
 * criterio que el mapper de Maximo).
 *
 * Subir la versión cuando cambie CUALQUIER regla de mapeo: el staging la
 * persiste por fila y permite re-mapear desde `raw` sin re-descargar.
 */
// 1.1.0: Cancelled/AuthorizationStatus/ClosingDate (A6); 1.1.1: approvers en
// snake_case (B5); 1.2.0: importes en la moneda del documento (DocTotalFc /
// RowTotalFC), saldo disponible, solicitudes base y UserSign; 1.3.0: subtotal
// sin IVA de la OC = suma estricta de sus líneas (K6). Un cambio de versión
// fuerza el re-mapeo aunque el raw no cambie (ver SapStagingService), así que
// basta un sync full tras desplegar. La versión es una sola para todas las
// entidades y desde L1 (2026-10-08) nadie tiene que lanzarlo: el full diario
// (o su recuperación al arrancar) re-mapea OC, solicitudes y proveedores, y la
// cola de autorización ya es full en cada tick horario. Ese re-mapeo sale
// 'remapped', sin tocar last_changed_at; 'updated' es solo un raw distinto.
// 1.4.0 (2026-12-01): sin la PO de Maximo en NumAtCard, la anotada al
// principio de los Comentarios (`maximoPonumFromComments`).
export const SAP_MAPPER_VERSION = '1.4.0';

/**
 * Moneda local de la sociedad (PRD_ABENT, validado 2026-09-23). `DocTotal`,
 * `LineTotal` y `GrossTotal` vienen SIEMPRE en esta moneda; en un documento
 * en USD/EUR el importe en su moneda está en `DocTotalFc` / `RowTotalFC` /
 * `GrossTotalFC` (OC 5128: DocTotal 421,530.49 MXN = DocTotalFc 22,620 USD).
 */
export const SAP_LOCAL_CURRENCY = 'MXN';

/** ObjectType de la solicitud de pedido (BaseType de una línea copiada de ella). */
const PURCHASE_REQUEST_OBJECT = 1470000113;

/**
 * Placeholder de las listas de valores de los UDF: el ERP lo trae de fábrica
 * cuando nadie ha capturado el campo. Cuenta como SIN DATO (nunca se muestra
 * como clasificación real) — validado con Henry: la captura real arrancó el
 * 2026-09-15 y es incremental.
 */
const UDF_PLACEHOLDER = 'SELECCIONAR';

export function toSapPurchaseOrder(raw: unknown): SapPurchaseOrderDto {
  const doc = asRecord(raw, 'PurchaseOrders') as SapRawPurchaseOrder;
  const docEntry = requireDocEntry(doc.DocEntry);
  const currency = documentCurrency(doc);
  const lines = mapLines(doc.DocumentLines, currency);
  const docTotal = isForeign(currency)
    ? toNumberOrNull(doc.DocTotalFc) // sin él no se puede afirmar el importe
    : toNumberOrNull(doc.DocTotal);
  return {
    docEntry,
    docNum: toIntOrNull(doc.DocNum),
    docDate: toIsoOrNull(doc.DocDate),
    docDueDate: toIsoOrNull(doc.DocDueDate),
    updateDate: toIsoOrNull(doc.UpdateDate),
    documentStatus: toTextOrNull(doc.DocumentStatus),
    ...cancelFields(doc),
    comments: toTextOrNull(doc.Comments),
    cardCode: toTextOrNull(doc.CardCode),
    cardName: toTextOrNull(doc.CardName),
    docTotal,
    // K6: sin IVA y en la misma moneda que docTotal; null = no disponible.
    subtotal: strictLineSubtotal(lines),
    currency,
    openTotal: openTotal(lines, docTotal),
    userSign: toIntOrNull(doc.UserSign),
    maximoPonum: maximoPonumOf(doc),
    createdByName: null,
    baseRequestEntries: [
      ...new Set(
        lines
          .map((l) => l.baseRequestEntry)
          .filter((e): e is number => e !== null),
      ),
    ].sort((a, b) => a - b),
    lines,
    ...lineAggregates(lines),
  };
}

export function toSapPurchaseRequest(raw: unknown): SapPurchaseRequestDto {
  const doc = asRecord(raw, 'PurchaseRequests') as SapRawPurchaseRequest;
  const docEntry = requireDocEntry(doc.DocEntry);
  const currency = documentCurrency(doc);
  const lines = mapLines(doc.DocumentLines, currency);
  return {
    docEntry,
    docNum: toIntOrNull(doc.DocNum),
    docDate: toIsoOrNull(doc.DocDate),
    docDueDate: toIsoOrNull(doc.DocDueDate),
    requiredDate: toIsoOrNull(doc.RequriedDate),
    updateDate: toIsoOrNull(doc.UpdateDate),
    documentStatus: toTextOrNull(doc.DocumentStatus),
    ...cancelFields(doc),
    comments: toTextOrNull(doc.Comments),
    requester: toTextOrNull(doc.Requester),
    requesterName: toTextOrNull(doc.RequesterName),
    // El SL rechaza $select=DocTotal en PurchaseRequests: se suman las
    // líneas (sin IVA) en la moneda del documento. Ojo: una solicitud en MXN
    // puede traer líneas con precio en USD; el importe sigue siendo MXN.
    docTotal: sumLineTotals(lines),
    currency,
    lines,
    ...lineAggregates(lines),
  };
}

export function toSapBusinessPartner(raw: unknown): SapBusinessPartnerDto {
  const bp = asRecord(raw, 'BusinessPartners') as SapRawBusinessPartner;
  const cardCode = toTextOrNull(bp.CardCode);
  if (cardCode === null) {
    throw new SapMappingError('CardCode ausente o vacío', 'CardCode');
  }
  return {
    cardCode,
    cardName: toTextOrNull(bp.CardName),
    cardType: toTextOrNull(bp.CardType),
    federalTaxId: toTextOrNull(bp.FederalTaxID),
    email: toTextOrNull(bp.EmailAddress),
    phone1: toTextOrNull(bp.Phone1),
    phone2: toTextOrNull(bp.Phone2),
    contactPerson: toTextOrNull(bp.ContactPerson),
    website: toTextOrNull(bp.Website),
    currency: toTextOrNull(bp.Currency),
    sapValid: toSapBoolOrNull(bp.Valid),
    sapFrozen: toSapBoolOrNull(bp.Frozen),
    updateDate: toIsoOrNull(bp.UpdateDate),
  };
}

/**
 * Solicitud de autorización (B5) enriquecida con catálogos: nombres de
 * usuario/etapa/plantilla y datos del borrador. Sin catálogo → null (nunca
 * se inventa). `raw` que se persiste = { request, draft } para que el hash
 * detecte cambios de cualquiera de los dos.
 */
export function toSapApprovalRequest(
  raw: unknown,
  catalogs: SapApprovalCatalogs,
): SapApprovalRequestDto {
  const req = asRecord(raw, 'ApprovalRequests') as SapRawApprovalRequest;
  const code = toIntOrNull(req.Code);
  if (code === null) {
    throw new SapMappingError('Code ausente o no numérico', 'Code');
  }
  const draftEntry = toIntOrNull(req.DraftEntry);
  const draft =
    draftEntry === null ? undefined : catalogs.drafts.get(draftEntry);
  const templateId = toIntOrNull(req.ApprovalTemplatesID);
  const stage = toIntOrNull(req.CurrentStage);
  const originatorId = toIntOrNull(req.OriginatorID);
  const lines = Array.isArray(req.ApprovalRequestLines)
    ? req.ApprovalRequestLines
    : [];
  const approvers: SapApprovalLineDto[] = lines.map((entry) => {
    const line = (isRecord(entry) ? entry : {}) as SapRawApprovalLine;
    const stageCode = toIntOrNull(line.StageCode);
    const userId = toIntOrNull(line.UserID);
    return {
      stageCode,
      stageName:
        stageCode === null ? null : (catalogs.stages.get(stageCode) ?? null),
      userId,
      userName: userId === null ? null : (catalogs.users.get(userId) ?? null),
      status: toTextOrNull(line.Status),
      updateDate: toIsoOrNull(line.UpdateDate),
    };
  });
  return {
    code,
    approvalTemplateId: templateId,
    templateName:
      templateId === null ? null : (catalogs.templates.get(templateId) ?? null),
    objectType: toTextOrNull(req.ObjectType),
    isDraft: toYnOrNull(req.IsDraft),
    draftEntry,
    draftType: toTextOrNull(req.DraftType),
    objectEntry: toIntOrNull(req.ObjectEntry),
    status: toTextOrNull(req.Status),
    remarks: toTextOrNull(req.Remarks),
    currentStage: stage,
    currentStageName:
      stage === null ? null : (catalogs.stages.get(stage) ?? null),
    originatorId,
    originatorName:
      originatorId === null ? null : (catalogs.users.get(originatorId) ?? null),
    creationDate: toIsoOrNull(req.CreationDate),
    docNum: toIntOrNull(draft?.DocNum),
    docDate: toIsoOrNull(draft?.DocDate),
    docTotal: isForeign(toTextOrNull(draft?.DocCurrency))
      ? toNumberOrNull(draft?.DocTotalFc)
      : toNumberOrNull(draft?.DocTotal),
    currency: toTextOrNull(draft?.DocCurrency),
    cardName: toTextOrNull(draft?.CardName),
    requesterName: toTextOrNull(draft?.RequesterName),
    approvers,
  };
}

/**
 * Hash estable del documento crudo (sha256 del JSON tal cual llegó) para
 * detección de cambios en staging: `UpdateDate` de SAP tiene granularidad
 * de día y no distingue dos ediciones el mismo día.
 */
export function sapRawHash(raw: unknown): string {
  return createHash('sha256').update(JSON.stringify(raw)).digest('hex');
}

// ---------------------------------------------------------------------------
// Helpers puros
// ---------------------------------------------------------------------------

/**
 * Campos de cancelación/autorización/cierre (A6): SAP no distingue una
 * cancelada por DocumentStatus (llega bost_Close) sino por `Cancelled`.
 */
function cancelFields(doc: {
  Cancelled?: unknown;
  CancelStatus?: unknown;
  AuthorizationStatus?: unknown;
  Confirmed?: unknown;
  ClosingDate?: unknown;
}): {
  cancelled: boolean | null;
  cancelStatus: string | null;
  authorizationStatus: string | null;
  confirmed: boolean | null;
  closingDate: string | null;
} {
  return {
    cancelled: toSapBoolOrNull(doc.Cancelled),
    cancelStatus: toTextOrNull(doc.CancelStatus),
    authorizationStatus: toTextOrNull(doc.AuthorizationStatus),
    confirmed: toSapBoolOrNull(doc.Confirmed),
    closingDate: toIsoOrNull(doc.ClosingDate),
  };
}

/** Formato del PONUM de Maximo (PO + dígitos). */
const MAXIMO_PONUM_PATTERN = /^PO\d+$/;

/**
 * PONUM de Maximo de una OC de SAP: el de `NumAtCard` y, si no trae, el de
 * sus Comentarios (1.4.0). Es la liga de D1 (la OC se cuenta del lado de
 * Maximo), del origen, del solicitante, del comprador y de la descripción.
 */
export function maximoPonumOf(doc: SapRawPurchaseOrder): string | null {
  return maximoPonumFromNumAtCard(doc) ?? maximoPonumFromComments(doc.Comments);
}

/**
 * `NumAtCard` cuando la creó la integración (trae U_POID) o cuando tiene el
 * formato de PONUM (en 2024 se capturaban a mano con esa referencia).
 * Validado en PRD_ABENT 2026-09-23: 1,597 OC con NumAtCard = PO…; el resto
 * de las referencias son del proveedor (cotizaciones, facturas) y se ignoran.
 */
export function maximoPonumFromNumAtCard(doc: {
  NumAtCard?: unknown;
  U_POID?: unknown;
}): string | null {
  const ref = toTextOrNull(doc.NumAtCard);
  if (ref === null) return null;
  const fromIntegration =
    toTextOrNull(doc.U_POID) !== null || toIntOrNull(doc.U_POID) !== null;
  return fromIntegration || MAXIMO_PONUM_PATTERN.test(ref) ? ref : null;
}

/** La PO en el texto: «PO104954», «PO 104954», «PO-104954» o «PO PO104954». */
const PO_EN_COMENTARIO = String.raw`po\s*-?\s*(?:po\s*)?(\d{6,7})(?!\d)`;
/** Las frases con que Compras antepone la PO. */
const ANTES_DE_LA_PO = String.raw`(?:este\s+pedido\s+corresponde\s+a\s+la|corresponde\s+a\s+la|p[ae]dido\s+basado\s+en|basad[oa]s?\s+d?e?n(?:\s+(?:la|el))?(?:\s+(?:pedido|oc))?|sap|no\s+m[ij]gr[oó])`;
const PO_AL_PRINCIPIO = new RegExp(
  String.raw`^(?:${ANTES_DE_LA_PO}\s*)?${PO_EN_COMENTARIO}`,
  'iu',
);
/** «… - Basado en PO103702» en medio del comentario. */
const BASADO_EN_PO = new RegExp(
  String.raw`\bbasad[oa]s?\s+d?e?n(?:\s+(?:la|el))?(?:\s+(?:pedido|oc))?\s*${PO_EN_COMENTARIO}`,
  'iu',
);
/** Un complemento es otra compra ligada a la PO, no la misma. */
const COMPLEMENTO = /\bcompl(?:emento|ento)\b/iu;

/**
 * 1.4.0 (2026-12-01, decisión de Alex): desde abril de 2026, cuando una PO de
 * Maximo no pasa a SAP, Compras captura la OC a mano y anota la PO solo en
 * los Comentarios («PO104954 - No Migro», «Basado en PO104913 -No migró a
 * SAP»), con NumAtCard vacío. Es la misma compra si la PO va:
 *  - al principio, sola o detrás de la frase de referencia («ESTE PEDIDO
 *    CORRESPONDE A LA PO …», «Basado en la …», «Basado en pedido …», «Pedido
 *    basado en …», «SAP …», «No migró …», «Corresponde a la …»);
 *  - o detrás de «Basado en» en medio del texto («Reemplazo de tubería … -
 *    Basado en PO103702»).
 * Con varias PO, la primera. No se liga un complemento («Complemento de
 * PO103628», «Complento de OC 4502 CAPEX PO103574»: otra compra), ni una PO
 * mencionada en medio de otro texto, ni la que va detrás de un pedido de SAP
 * («Basado en pedido 2574 PO 102851»). Si la PO no existe en Maximo o está
 * cancelada allá, D1 sigue contando la OC en SAP.
 */
export function maximoPonumFromComments(comments: unknown): string | null {
  const text = toTextOrNull(comments);
  if (text === null) return null;
  const limpio = text.replace(/\s+/g, ' ').replace(/^["“”'´`\s#*.\-–—]+/, '');
  if (COMPLEMENTO.test(limpio)) return null;
  const match = PO_AL_PRINCIPIO.exec(limpio) ?? BASADO_EN_PO.exec(limpio);
  return match ? `PO${match[1]}` : null;
}

function isForeign(currency: string | null): boolean {
  return currency !== null && currency !== SAP_LOCAL_CURRENCY;
}

/**
 * DocCurrency del documento. Un raw sincronizado sin él (solicitudes antes
 * de 1.2.0) se resuelve por las líneas: RowTotalFC es 0 en todas si y solo
 * si el documento está en moneda local. Si no hay con qué decidir → null.
 */
function documentCurrency(doc: {
  DocCurrency?: unknown;
  DocumentLines?: unknown;
}): string | null {
  const declared = toTextOrNull(doc.DocCurrency);
  if (declared !== null) return declared;
  const lines = Array.isArray(doc.DocumentLines) ? doc.DocumentLines : [];
  if (lines.length === 0) return null;
  const allLocal = lines.every((entry) => {
    const line = (isRecord(entry) ? entry : {}) as SapRawDocumentLine;
    return toNumberOrNull(line.RowTotalFC) === 0;
  });
  return allLocal ? SAP_LOCAL_CURRENCY : null;
}

function mapLines(
  rawLines: unknown,
  docCurrency: string | null,
): SapDocumentLineDto[] {
  if (!Array.isArray(rawLines)) return [];
  const foreign = isForeign(docCurrency);
  return rawLines.map((entry) => {
    const line = (isRecord(entry) ? entry : {}) as SapRawDocumentLine;
    const baseType = toIntOrNull(line.BaseType);
    return {
      lineNum: toIntOrNull(line.LineNum),
      itemCode: toTextOrNull(line.ItemCode),
      itemDescription: toTextOrNull(line.ItemDescription),
      lineTotal: toNumberOrNull(foreign ? line.RowTotalFC : line.LineTotal),
      grossTotal: toNumberOrNull(foreign ? line.GrossTotalFC : line.GrossTotal),
      currency: docCurrency,
      quantity: toNumberOrNull(line.Quantity),
      openQuantity: toNumberOrNull(line.RemainingOpenQuantity),
      open: line.LineStatus === 'bost_Open',
      baseRequestEntry:
        baseType === PURCHASE_REQUEST_OBJECT
          ? toIntOrNull(line.BaseEntry)
          : null,
      clasGts: normalizeUdfText(line.U_Clas_gts),
      impAhorro: toNumberOrNull(line.U_Imp_ahorro),
      procComp: normalizeUdfText(line.U_Proc_Comp),
    };
  });
}

function lineAggregates(lines: SapDocumentLineDto[]): {
  linesTotal: number;
  linesClassified: number;
  ahorroTotal: number | null;
} {
  const linesClassified = lines.filter((l) => l.clasGts !== null).length;
  const withAhorro = lines.filter((l) => l.impAhorro !== null);
  const ahorroTotal =
    withAhorro.length === 0
      ? null // T10: sin capturas reales NO se inventa un 0
      : round2(withAhorro.reduce((sum, l) => sum + (l.impAhorro ?? 0), 0));
  return { linesTotal: lines.length, linesClassified, ahorroTotal };
}

/**
 * Saldo disponible de una OC: lo que falta por recibir/facturar, con IVA y
 * en la moneda del documento. Cada línea abierta aporta su importe bruto ×
 * cantidad pendiente / cantidad (SAP baja RemainingOpenQuantity con cada
 * entrada o factura; su OpenAmount no refleja los consumos parciales). La
 * proporción se aplica al total del documento para respetar descuentos de
 * cabecera. Las líneas cerradas (y las de una cancelada) aportan 0.
 * null si no hay líneas con cantidad o no se conoce el total.
 */
function openTotal(
  lines: SapDocumentLineDto[],
  docTotal: number | null,
): number | null {
  if (docTotal === null) return null;
  let gross = 0;
  let pending = 0;
  let usable = 0;
  for (const line of lines) {
    if (line.grossTotal === null || line.quantity === null) continue;
    if (line.quantity <= 0) continue;
    usable += 1;
    gross += line.grossTotal;
    if (line.open && line.openQuantity !== null && line.openQuantity > 0) {
      const ratio = Math.min(line.openQuantity, line.quantity) / line.quantity;
      pending += line.grossTotal * ratio;
    }
  }
  if (usable === 0) return null;
  if (gross === 0) return 0;
  return round2((docTotal * pending) / gross);
}

/**
 * Subtotal sin IVA de una OC (K6), en la moneda del documento: la suma de
 * `lineTotal` (LineTotal en MXN, RowTotalFC en USD/EUR; ver mapLines)
 * redondeada a 2 decimales. Regla estricta, la misma que LINECOST en Maximo:
 * null si la OC no trae líneas o si a alguna le falta el importe, porque una
 * suma parcial subestimaría la OC sin que se note. No se estima con DocTotal
 * ni con VatSum (no se pide en PO_SELECT). Validado en la copia de dev al
 * 1-oct: DocTotal = Σ líneas + Σ impuesto en el 100% de las 3,350 OC no
 * canceladas.
 */
function strictLineSubtotal(lines: SapDocumentLineDto[]): number | null {
  if (lines.length === 0) return null;
  let sum = 0;
  for (const line of lines) {
    if (line.lineTotal === null) return null;
    sum += line.lineTotal;
  }
  return round2(sum);
}

/**
 * Importe de una SOLICITUD: suma las líneas que traen importe aunque falten
 * otras (null solo si ninguna lo trae). No sigue la regla estricta de
 * strictLineSubtotal a propósito (K6): es el único importe que hay de la
 * solicitud (el SL no deja pedir DocTotal), no hay total con IVA junto al
 * cual pueda quedar como "No disponible", y volverla estricta dejaría sin
 * monto, en pantallas y en la serie de Reportes, a solicitudes que hoy lo
 * tienen.
 */
function sumLineTotals(lines: SapDocumentLineDto[]): number | null {
  const withTotal = lines.filter((l) => l.lineTotal !== null);
  if (withTotal.length === 0) return null;
  return round2(withTotal.reduce((sum, l) => sum + (l.lineTotal ?? 0), 0));
}

/** UDF de texto: null / vacío / placeholder "SELECCIONAR" → null (sin dato). */
function normalizeUdfText(value: unknown): string | null {
  const text = toTextOrNull(value);
  if (text === null) return null;
  return text.toUpperCase() === UDF_PLACEHOLDER ? null : text;
}

function requireDocEntry(value: unknown): number {
  const parsed = toIntOrNull(value);
  if (parsed === null) {
    throw new SapMappingError('DocEntry ausente o no numérico', 'DocEntry');
  }
  return parsed;
}

function asRecord(value: unknown, entity: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new SapMappingError(
      `el documento de ${entity} no es un objeto`,
      'documento',
    );
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toTextOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function toIntOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toIsoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : value;
}

/** Banderas 'Y' / 'N' (IsDraft). Cualquier otra cosa → null. */
function toYnOrNull(value: unknown): boolean | null {
  if (value === 'Y') return true;
  if (value === 'N') return false;
  return null;
}

/** Booleanos de SAP B1: 'tYES' / 'tNO'. Cualquier otra cosa → null. */
function toSapBoolOrNull(value: unknown): boolean | null {
  if (value === 'tYES') return true;
  if (value === 'tNO') return false;
  return null;
}

function round2(value: number): number {
  // Épsilon contra el clásico 1.005*100 = 100.4999… del punto flotante.
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
