/**
 * Mapper SAP 1.4.0 (2026-12-01, decisión de Alex) — la PO de Maximo de una
 * OC capturada a mano en SAP, anotada solo en los Comentarios. Los casos son
 * formas reales de PRD_ABENT (dev); los números son los de dev.
 */
import {
  maximoPonumFromComments,
  maximoPonumFromNumAtCard,
  SAP_MAPPER_VERSION,
  toSapPurchaseOrder,
} from './sap.mapper';

const po = (over: Record<string, unknown> = {}) => ({
  DocEntry: 6500,
  DocNum: 6241,
  DocumentStatus: 'bost_Open',
  DocTotal: 1879747,
  DocCurrency: 'MXN',
  DocumentLines: [],
  ...over,
});

describe('maximoPonumFromComments: la PO de Maximo anotada en los Comentarios', () => {
  it('la versión del mapper sube a 1.4.0 (el full diario re-mapea)', () => {
    expect(SAP_MAPPER_VERSION).toBe('1.4.0');
  });

  it('al principio, sola o detrás de la frase de referencia, en sus variantes', () => {
    for (const [comentario, ponum] of [
      ['PO104954 - No Migro', 'PO104954'],
      ['PO104954 / NO MIGRO DE MÁXIMO', 'PO104954'],
      ['PO 104954', 'PO104954'],
      ['PO-104954 No migró', 'PO104954'],
      ['Basado en PO104913 -No migró a SAP', 'PO104913'],
      ['Basado en  PO104913Staff Fee Julio 2025', 'PO104913'],
      ['"Basado en  PO104913Vehiculo jetta, afinación menor"', 'PO104913'],
      ['BASADO EN LA PO104954', 'PO104954'],
      ['BASADO EN LA PO PO104954', 'PO104954'],
      ['Basado en pedido PO104954 - No migró a SAP', 'PO104954'],
      ['BASADA EN LA PO\r104954', 'PO104954'],
      ['BASADO N LA PO103288', 'PO103288'],
      ['BASADOS EN LA PO103221', 'PO103221'],
      ['Basado den la PO103221', 'PO103221'],
      ['ESTE PEDIDO CORRESPONDE A LA PO PO103111', 'PO103111'],
      ['Corresponde a la PO103111', 'PO103111'],
      ['Pedido basado en PO 102851', 'PO102851'],
      ['Padido basado en PO102851', 'PO102851'],
      ['SAP PO104954', 'PO104954'],
      ['No migro PO104679', 'PO104679'],
      ['NO MJGRO PO104679', 'PO104679'],
      ['PO104954 - No Mjgro', 'PO104954'],
      ['Basado en PO104176 por falta de integración a SAP.', 'PO104176'],
      ['PO104954 en Máximo', 'PO104954'],
    ] as const) {
      expect([comentario, maximoPonumFromComments(comentario)]).toEqual([
        comentario,
        ponum,
      ]);
    }
  });

  it('«Basado en PO…» en medio del texto también es la misma compra', () => {
    expect(
      maximoPonumFromComments(
        'Reemplazo de tubería de red de drenaje sanitario de 8"Ø de registro S11 a S12 - Basado en PO103702',
      ),
    ).toBe('PO103702');
  });

  it('con varias PO, la primera', () => {
    expect(
      maximoPonumFromComments('BAsado en PO 102953, PO 102834, 102798, 12896'),
    ).toBe('PO102953');
    expect(
      maximoPonumFromComments('Basado en la PO 102953, PO 102798, PO102888'),
    ).toBe('PO102953');
  });

  it('no liga: complementos, una PO mencionada en otro texto ni la que va detrás de un pedido de SAP', () => {
    for (const comentario of [
      // otra compra ligada a la PO
      'Complemento de PO103628 - 4561',
      'Complento de OC 4502 CAPEX PO103574',
      'PO103628 complemento de flete',
      // la PO no es la referencia de la OC
      'Ajuste de la OC por PO104954 de bombas',
      'Se agrega ITEM O&M000076 Flete a la PO104954',
      // ambiguo: un pedido de SAP antes de la PO
      'Basado en pedido 2574 PO 102851',
      'Bada en Pedido 2614 SAP y PO102862',
      // referencias que no son una PO de Maximo
      'PEDIDO 4321 CORRESPONDE AL AÑO 2023',
      'Basado en el pedido 1234 del 2024',
      'Basado en OC 4502',
      'Polea 123456 para banda',
      // vacíos
      '',
      '   ',
      null,
      undefined,
    ]) {
      expect([comentario, maximoPonumFromComments(comentario)]).toEqual([
        comentario,
        null,
      ]);
    }
  });

  it('la PO lleva 6 o 7 dígitos (no corta un número más largo)', () => {
    expect(maximoPonumFromComments('PO1049540')).toBe('PO1049540');
    expect(maximoPonumFromComments('PO10495401')).toBeNull();
    expect(maximoPonumFromComments('PO10495')).toBeNull();
  });
});

describe('toSapPurchaseOrder: NumAtCard manda; los Comentarios, de respaldo', () => {
  it('sin NumAtCard, la PO de los Comentarios', () => {
    expect(
      toSapPurchaseOrder(po({ Comments: 'No migro PO104679' })).maximoPonum,
    ).toBe('PO104679');
  });

  it('con NumAtCard de PONUM, ese aunque los Comentarios traigan otra', () => {
    expect(
      toSapPurchaseOrder(
        po({ NumAtCard: 'PO104176', U_POID: '22864', Comments: 'PO104000' }),
      ).maximoPonum,
    ).toBe('PO104176');
    expect(
      maximoPonumFromNumAtCard({ NumAtCard: 'PO103056', U_POID: null }),
    ).toBe('PO103056');
  });

  it('una referencia del proveedor en NumAtCard no tapa la PO de los Comentarios', () => {
    expect(
      toSapPurchaseOrder(
        po({ NumAtCard: 'COT-55', Comments: 'Basado en PO104913' }),
      ).maximoPonum,
    ).toBe('PO104913');
  });

  it('sin PO en ninguno de los dos, null', () => {
    expect(
      toSapPurchaseOrder(po({ NumAtCard: 'FAC 99', Comments: 'Renta de grúa' }))
        .maximoPonum,
    ).toBeNull();
  });
});
