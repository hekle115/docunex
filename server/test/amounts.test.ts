import { describe, expect, it } from 'vitest';
import { extractAmounts, parseAmount } from '../src/classify/amounts.js';

describe('importes de factura', () => {
  it('interpreta los formatos de cifras', () => {
    expect(parseAmount('1.234,56')).toBe(1234.56);
    expect(parseAmount('1\u00a0234,56')).toBe(1234.56);
    expect(parseAmount('1,234.56')).toBe(1234.56);
    expect(parseAmount('1234.5')).toBe(1234.5);
    expect(parseAmount('1.234')).toBe(1234);
    expect(parseAmount('12,5')).toBe(12.5);
  });

  const cases: Array<[string, string, Record<string, number>]> = [
    ['etiqueta y cifra en la misma línea', 'Base imponible: 350,00 €\nIVA 21%: 73,50 €\nTotal a pagar: 423,50 €', { base: 350, iva: 73.5, total: 423.5 }],
    ['sin símbolo de euro y con subtotal', 'Subtotal 80,00\nIVA (10%) 8,00\nTOTAL 88,00', { base: 80, iva: 8, total: 88 }],
    ['cifras en la línea de abajo', 'BASE IMPONIBLE\n1.250,00 €\nI.V.A. 21 %\n262,50 €\nTOTAL FACTURA\n1.512,50 €', { base: 1250, iva: 262.5, total: 1512.5 }],
    ['tabla de títulos y cifras', 'Base imponible % IVA Cuota IVA Total\n500,00 21% 105,00 605,00 €', { base: 500, iva: 105, total: 605 }],
    ['tabla sin porcentaje', 'BASE IMPONIBLE   IVA   TOTAL\n1.000,00   210,00   1.210,00', { base: 1000, iva: 210, total: 1210 }],
    ['con retención de IRPF', 'Base imponible 1.000,00 €\nIVA 21 % 210,00 €\nRetención IRPF 15 % -150,00 €\nTotal factura 1.060,00 €', { base: 1000, iva: 210, irpf: 150, total: 1060 }],
    ['varios tipos de IVA', 'Base 21%: 100,00\nIVA 21%: 21,00\nBase 10%: 50,00\nIVA 10%: 5,00\nTOTAL: 176,00 €', { base: 150, iva: 26, total: 176 }],
    ['total con IVA incluido', 'Importe neto 2.000,00\nIVA 21% 420,00\nTotal (IVA incluido) 2.420,00 €', { base: 2000, iva: 420, total: 2420 }],
    ['euro delante', 'Base Imponible € 99,17\nIVA € 20,83\nTOTAL € 120,00', { base: 99.17, iva: 20.83, total: 120 }],
    ['líneas de detalle con columna Total', 'Concepto Cant. Precio Total\nTornillos 10 1,50 15,00\nTuercas 20 0,50 10,00\nBase imponible 25,00\nIVA 21% 5,25\nTOTAL 30,25 €', { base: 25, iva: 5.25, total: 30.25 }],
    ['columna de etiquetas y columna de cifras', 'Base imponible\nIVA 21%\nTotal\n100,00 €\n21,00 €\n121,00 €', { base: 100, iva: 21, total: 121 }],
    ['solo el total', 'Gracias por su compra\nTOTAL 45,90 EUR', { total: 45.9 }],
    ['total neto a pagar', 'Base imponible 1.000,00\nIVA 210,00\nIRPF -150,00\nTotal neto a pagar 1.060,00', { base: 1000, iva: 210, irpf: 150, total: 1060 }],
    ['cifras enteras sin euro', 'BASE IMPONIBLE 1000\nIVA 21% 210\nTOTAL 1210', { base: 1000, iva: 210, total: 1210 }],
    ['sin euro, con decimales y sin etiqueta de IVA en cifra', 'Subtotal: 49,59\nI.V.A.: 10,41\nTotal: 60,00', { base: 49.59, iva: 10.41, total: 60 }],
    ['IVA sin porcentaje marcado', 'Base imponible 100,00\nIVA 21 21,00\nTotal 121,00', { base: 100, iva: 21, total: 121 }],
    ['sin cifras de factura', 'Contrato de arrendamiento firmado el 03/11/2026 entre las partes.', {}],
  ];
  for (const [name, text, expected] of cases) {
    it(name, () => expect(extractAmounts(text)).toEqual(expected));
  }
});
