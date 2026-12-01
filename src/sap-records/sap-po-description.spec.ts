import { cleanSapComments, sapPoDescription } from './sap-po-description';

/**
 * Pedido de Ingrid (2026-12-01): descripción de la OC de SAP. Los casos son
 * formas reales de los Comentarios en PRD_ABENT (dev), con otros números.
 */

describe('cleanSapComments: los Comentarios sin lo que agrega SAP ni referencias', () => {
  it('quita «Basado en Solicitud de compra N.» al final o en medio', () => {
    expect(
      cleanSapComments(
        'SERVICIOS ADMINISTRADOS CDMX Basado en Solicitud de compra 1234.',
      ),
    ).toBe('SERVICIOS ADMINISTRADOS CDMX');
    expect(
      cleanSapComments(
        'CURSO INDUCCION A LA EMPRESA. Basado en Solicitud de compra 12.\rCAPACITACIÓN',
      ),
    ).toBe('CURSO INDUCCION A LA EMPRESA. CAPACITACIÓN');
    // el número propio del texto se queda
    expect(
      cleanSapComments(
        'Servicio de Administración de Nomina -2025 Basado en Solicitud de compra 345.',
      ),
    ).toBe('Servicio de Administración de Nomina -2025');
  });

  it('solo el texto de SAP, vacío o solo espacios → null', () => {
    expect(cleanSapComments('Basado en Solicitud de compra 1234.')).toBeNull();
    expect(cleanSapComments('  \r\n ')).toBeNull();
    expect(cleanSapComments('')).toBeNull();
    expect(cleanSapComments(null)).toBeNull();
  });

  it('el texto de SAP cortado en el límite de 254 caracteres se quita', () => {
    const propio = `IDEASHARE KEY ${'es un dispositivo inalámbrico '.repeat(7)}`;
    const cortado = `${propio}Basado en Solicitud de com`.slice(0, 254);
    expect(cortado.length).toBeGreaterThanOrEqual(250);
    expect(cleanSapComments(cortado)).toBe(propio.trim());
    // un comentario corto que termina en «Basado» no se toca
    expect(cleanSapComments('Material basado')).toBe('Material basado');
  });

  it('solo una referencia a una PO u otro pedido → null (va la primera línea)', () => {
    for (const comentario of [
      'PO104954',
      'ESTE PEDIDO CORRESPONDE A LA PO PO104954',
      'BASADO EN LA PO104954',
      'Basado en pedido PO104954',
      'SAP PO104954',
      'PO104954 - No Migro',
      'PO104954 / NO MIGRO DE MÁXIMO',
      'PO104954 NO MIGRO DE SAP',
      'NO MIGRO PO104954',
      'PO104954 - No migró PO a SAP',
      'PO104954 - No Mjgro',
      'PEDIDO 4321 CORRESPONDE AL AÑO 2023',
      'Basado en PO104913 - No migró a SAP',
      'Basado en PO104913 -No migró a SAP',
      'BASADO EN LA PO\r104954',
      'Basado en el pedido 1234 del 2024',
      'Basado en Pedidos 123.',
      'Pedido basado en 1234',
      '12345',
    ]) {
      expect([comentario, cleanSapComments(comentario)]).toEqual([
        comentario,
        null,
      ]);
    }
  });

  it('la referencia al principio pegada al texto se quita y el texto se queda', () => {
    expect(cleanSapComments('Basado en  PO104913Staff Fee Julio 2025')).toBe(
      'Staff Fee Julio 2025',
    );
    expect(
      cleanSapComments('"Basado en  PO104913Vehiculo jetta, afinación menor"'),
    ).toBe('Vehiculo jetta, afinación menor');
    expect(
      cleanSapComments(
        'Basado en PO104913Material para reemplazo de centro de carga',
      ),
    ).toBe('Material para reemplazo de centro de carga');
  });

  it('una referencia en medio de un texto propio no se toca', () => {
    expect(cleanSapComments('Ajuste de la OC por PO104954 de bombas')).toBe(
      'Ajuste de la OC por PO104954 de bombas',
    );
    expect(cleanSapComments('Basado en facturas de Marzo 2025')).toBe(
      'Basado en facturas de Marzo 2025',
    );
  });
});

describe('sapPoDescription: de dónde sale la descripción', () => {
  it('la migrada toma la de su PO de Maximo, aunque traiga Comentarios', () => {
    expect(
      sapPoDescription({
        maximoDescription: '  Bomba  centrífuga\r\n',
        comments: 'Otra cosa',
        firstLine: 'Línea 1',
      }),
    ).toEqual({ description: 'Bomba centrífuga', source: 'maximo' });
  });

  it('sin PO de Maximo: los Comentarios limpios; sin ellos, la primera línea', () => {
    expect(
      sapPoDescription({
        maximoDescription: null,
        comments: 'RENOVACION DE EQUIPOS Basado en Solicitud de compra 77.',
        firstLine: 'Laptop',
      }),
    ).toEqual({ description: 'RENOVACION DE EQUIPOS', source: 'comentarios' });
    expect(
      sapPoDescription({
        maximoDescription: ' ',
        comments: 'PO104954 - No Migro',
        firstLine: ' Válvula  de bola ',
      }),
    ).toEqual({ description: 'Válvula de bola', source: 'linea' });
  });

  it('sin ninguno de los tres → null, sin inventar', () => {
    expect(
      sapPoDescription({
        maximoDescription: null,
        comments: null,
        firstLine: null,
      }),
    ).toEqual({ description: null, source: null });
  });
});
