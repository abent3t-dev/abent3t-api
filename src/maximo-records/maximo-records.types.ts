/**
 * Fase INT-5 — Tipos del módulo de lectura de staging Maximo.
 *
 * Serialización acordada: montos como `number` (las columnas son
 * Decimal(15,2): cualquier importe realista es representable exacto en un
 * double, mismo criterio que getStats de purchase-orders); fechas como Date
 * (Nest las emite ISO 8601); nulls explícitos, nunca campos omitidos —
 * con la única excepción de `raw`, que solo existe en el detalle para
 * PURCHASE_ADMINS (omitirlo ES el control de acceso).
 */

import type { VendorSource } from '../erp-vendors/maximo-vendor-xref';

/**
 * G1 (2026-09-28): proveedor EFECTIVO — el de SAP si la OC migró o por el
 * cruce de su código; si no, el de Maximo (ver erp-vendors/maximo-vendor-xref).
 * `vendor_id` / `vendor_name` conservan lo que dice el maestro de Maximo.
 */
export interface SupplierFields {
  /** Llave de agrupación/filtro: `sap:P0000219` o `maximo:P0000440`. */
  supplier_key: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  supplier_source: VendorSource | null;
  /** "en Maximo: NOMBRE (CÓDIGO)" cuando el nombre efectivo no es el de Maximo. */
  supplier_note: string | null;
}

export interface MaximoPurchaseOrderView extends SupplierFields {
  id: string;
  ponum: string;
  siteid: string | null;
  revisionnum: number | null;
  status: string | null;
  description: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  total_cost: number | null;
  currency: string | null;
  ab_ahorro: number | null;
  ab_tipocomp: string | null;
  ab_clasfpo: string | null;
  requested_by: string | null;
  /** D6: nombre del solicitante según los alias de Maximo; null = sin alias. */
  requested_by_name: string | null;
  /** E4: comprador (PO.PURCHASEAGENT) y su DISPLAYNAME en Maximo. */
  purchase_agent: string | null;
  purchase_agent_name: string | null;
  /** F1: quién creó la OC (CHANGEBY del primer estatus). */
  created_by: string | null;
  /**
   * E4/F1: comprador a mostrar. `comprador` = PURCHASEAGENT (alias >
   * DISPLAYNAME > usuario); `capturo` = sin PURCHASEAGENT, quién la creó.
   */
  buyer_name: string | null;
  buyer_kind: 'comprador' | 'capturo' | null;
  department: string | null;
  approved_at: Date | null;
  /** Usuario Maximo que aprobó (CHANGEBY del primer APPR); null si no aplica. */
  approved_by: string | null;
  /** D6: nombre del aprobador según los alias; null = sin alias. */
  approved_by_name: string | null;
  /** Primer WAPPR; approved_at - waiting_approval_at = días de aprobación. */
  waiting_approval_at: Date | null;
  created_at_source: Date | null;
  /**
   * K7.1 (2026-10-05): recepción (RECEIPTS: NONE / PARTIAL / COMPLETE);
   * null = no llega ("No disponible").
   */
  receipt_status: string | null;
  /** K7.1: estado de integración con SAP (PO.PO5 literal); null = sin dato. */
  integration_status: string | null;
  /**
   * K7.1: sin IVA = suma de POLINE.LINECOST, en la moneda de la OC; null si
   * no hay líneas o a alguna le falta LINECOST (no se estima). `total_cost`
   * (TOTALCOST) es con IVA.
   */
  subtotal: number | null;
  /**
   * K7.1: OC de SAP de la PO = min(DocNum) de sus copias en SAP
   * (`maximo_ponum`), la misma regla de Expeditación; null = no migró.
   */
  oc_sap: number | null;
  last_changed_at: Date | null;
  last_seen_at: Date;
  raw?: unknown;
}

/**
 * K7.1: línea de la OC derivada del raw canonizado (POLINE). Sin cantidad
 * pedida: ORDERQTY no llega en AB_COMPRAS.
 */
export interface MaximoPurchaseOrderLine {
  /** POLINENUM. */
  line_num: number | null;
  /** ITEMNUM (de la línea o de su ITEM). */
  item_num: string | null;
  description: string | null;
  /** RECEIVEDQTY. */
  received_qty: number | null;
  /** LINECOST: importe de la línea sin IVA. */
  line_cost: number | null;
  /** RECEIPTSCOMPLETE: la línea ya se recibió completa; null = sin dato. */
  receipts_complete: boolean | null;
}

export interface MaximoPurchaseOrderRevision {
  id: string;
  revisionnum: number | null;
  siteid: string | null;
  status: string | null;
  rowstamp: string | null;
  last_changed_at: Date | null;
  last_seen_at: Date;
}

export interface MaximoPurchaseOrderDetail {
  current: MaximoPurchaseOrderView;
  revisions: MaximoPurchaseOrderRevision[];
  /** K7.1: líneas de la revisión actual, por POLINENUM (sin número al final). */
  lines: MaximoPurchaseOrderLine[];
}

export interface MaximoContractView extends SupplierFields {
  id: string;
  prnum: string | null;
  contractnum: string | null;
  revisionnum: number | null;
  status: string | null;
  maxvol: number | null;
  total_cost: number | null;
  currency: string | null;
  start_date: Date | null;
  end_date: Date | null;
  vendor_id: string | null;
  vendor_name: string | null;
  requested_by: string | null;
  /** D6: nombre según alias de Maximo; null = sin alias. */
  requested_by_name: string | null;
  department: string | null;
  approved_at: Date | null;
  approved_by: string | null;
  approved_by_name: string | null;
  created_at_source: Date | null;
  /**
   * K3/K4 (2026-10-05): estatus DE LA PR (raíz de AB_CONTRATOS: WAPPR, APPR,
   * CLOSE, CAN), aparte de `status` (el del contrato; sin contrato, el de la
   * PR). null = sin dato (antes del primer full con el mapper de K3).
   */
  pr_status: string | null;
  /** K3: ISSUEDATE de la PR (su creación). */
  pr_issue_date: Date | null;
  /** K3: primer APPR de la PR = llegada a Compras; null = sin APPR. */
  pr_approved_at: Date | null;
  /** K3: STATUSDATE de la PR (desde cuándo está en su estatus). */
  pr_status_date: Date | null;
  contract_ref_num: string | null;
  contract_value: number | null;
  /** D7: monto de la PR (PR.TOTALCOST, base desconocida); null = sin dato. */
  pr_total: number | null;
  /** D8: consumido del contrato; null = no expuesto por la OS. */
  consumed_value: number | null;
  /** D8: valor − consumido; null si falta alguno (nunca 0). */
  balance_value: number | null;
  purchview_count: number;
  has_contract: boolean;
  /** I8: alguna OC vigente (no cancelada) usa esta PR. */
  has_po: boolean;
  /**
   * Pedido de Ingrid (2026-12-16), solo en la vista de solicitudes: las RQ
   * de la PR por sus OC (`maximoPrRqsSql`); vacío = sin RQ ligada.
   */
  rq_nums?: string[];
  last_changed_at: Date | null;
  last_seen_at: Date;
  raw?: unknown;
}

export interface MaximoContractRevision {
  id: string;
  contractnum: string | null;
  revisionnum: number | null;
  status: string | null;
  pr_rowstamp: string | null;
  contract_rowstamp: string | null;
  last_changed_at: Date | null;
  last_seen_at: Date;
}

/** Línea de contrato derivada de raw.CONTRACTLINE (mejor esfuerzo). */
export interface MaximoContractLine {
  lineNum: number | null;
  itemNum: string | null;
  description: string | null;
  quantity: number | null;
  unitCost: number | null;
}

/** Entrada del historial derivado de raw.CONTRACTSTATUS. */
export interface MaximoContractStatusEntry {
  status: string | null;
  changedAt: string | null;
}

/**
 * K3 (2026-10-05): cambio de estatus de la PR (PRSTATUS), leído de
 * `maximo_pr_status_history` (una vez por PR), no del raw.
 */
export interface MaximoPrStatusEntry {
  status: string;
  changedAt: Date | null;
  /** Usuario de Maximo (CHANGEBY). */
  changedBy: string | null;
  /** D6: nombre según los alias de Maximo; null = sin alias. */
  changedByName: string | null;
  /** MEMO (p. ej. el motivo de la cancelación). */
  memo: string | null;
}

export interface MaximoContractDetail {
  current: MaximoContractView;
  revisions: MaximoContractRevision[];
  lines: MaximoContractLine[];
  /** Historial del CONTRATO (raw.CONTRACTSTATUS); vacío sin contrato. */
  statusHistory: MaximoContractStatusEntry[];
  /** K3: historial de la PR, por fecha y PRSTATUSID; vacío sin prnum. */
  prStatusHistory: MaximoPrStatusEntry[];
}

export interface MaximoStatusCount {
  status: string | null;
  count: number;
}

export interface MaximoLastSyncRun {
  status: string;
  triggered_by: string;
  started_at: Date;
  finished_at: Date | null;
  records_inserted: number;
  records_updated: number;
  /** K8: mismo rowstamp, re-mapeadas por mapper o hash nuevos (no es cambio). */
  records_remapped: number;
  records_unchanged: number;
  records_failed: number;
}

export interface MaximoSummary {
  /**
   * Refleja MAXIMO_SYNC_ENABLED (leído del env directamente, no de la capa
   * de integración): permite
   * al dashboard distinguir "0 registros porque está apagado" de "0 reales".
   */
  syncEnabled: boolean;
  /** D4: año aplicado (null = todo). */
  year: number | null;
  purchaseOrders: { total: number; byStatus: MaximoStatusCount[] };
  contracts: {
    /** Filas PR–contrato de la vista (con y sin contrato). */
    total: number;
    /** Filas PR–contrato CON contrato (un contrato cuenta una vez por PR). */
    withContract: number;
    /**
     * H5 (2026-10-05): contratos distintos (por `contractnum`, la llave de
     * la pestaña Contratos agrupada), con el mismo año.
     */
    distinct: number;
    byStatus: MaximoStatusCount[];
  };
  /**
   * K4.4 (2026-10-05): solicitudes (PR) por el estatus DE LA PR, una por PR
   * (`CURRENT_MAXIMO_PRS`); con año, por su creación (`pr_issue_date`).
   * H8: `total` null (y `byStatus` vacío) con año cuando ninguna PR trae
   * estatus todavía (antes del primer full): sin base, no 0.
   */
  requests: { total: number | null; byStatus: MaximoStatusCount[] };
  lastSync: {
    purchase_orders: MaximoLastSyncRun | null;
    contracts: MaximoLastSyncRun | null;
  };
}
