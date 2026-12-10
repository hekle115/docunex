import { describe, expect, it } from 'vitest';
import { extractFields, issuerName, parseEuro } from '../src/classify/fields.js';
import { maskPII } from '../src/classify/mask.js';
import { classifyByRules, type CabinetRule } from '../src/classify/rules.js';
import { flatCabinets, SECTORS } from '../src/sectors.js';
import { suggestKeywords } from '../src/classify/suggest.js';

// Archivadores de empresa con sus subcarpetas (el id es el slug).
const parentOf = new Map<string, string>();
for (const c of SECTORS.empresa.cabinets) for (const ch of c.children ?? []) parentOf.set(ch.slug, c.slug);
const cabinets: CabinetRule[] = flatCabinets('empresa').map(c => ({ ...c, id: c.slug, parent_id: parentOf.get(c.slug) ?? null }));
const base = { filename: 'doc.pdf', fields: {}, matters: [], learned: new Map<string, string>() };

describe('campos', () => {
  it('extrae fecha, importe, NIF y número', () => {
    const f = extractFields('FACTURA Nº F-2026/118\nFecha: 03/11/2026\nCIF: B-12345678\nTotal factura: 1.234,56 €');
    expect(f).toMatchObject({ fecha: '2026-11-03', importe: 1234.56, nif: ['B12345678'], numero: 'F-2026/118' });
  });
  it('saca el nombre del emisor de la línea de su NIF', () => {
    expect(issuerName('Fecha: 02/12/2026\nPapelería Central SL - CIF B12345678\nCliente: Gestoría Gil', 'B12345678')).toBe('Papelería Central SL');
    expect(issuerName('Proveedor: Suministros Norte SL, CIF B-11111111', 'B11111111')).toBe('Suministros Norte SL');
    expect(issuerName('NIF B87654321 - Construcciones Mar SL', 'B87654321')).toBe('Construcciones Mar SL');
    expect(issuerName('CIF: B-12345678\nTotal 10,00 €', 'B12345678')).toBeUndefined();
    expect(issuerName('Cliente: Bufete Ejemplo CIF B22222222', 'B22222222')).toBeUndefined();
  });
  it('interpreta importes en formato español', () => {
    expect(parseEuro('1.234,56')).toBe(1234.56);
    expect(parseEuro('99.90')).toBe(99.9);
  });
});

describe('enmascarado', () => {
  it('oculta DNI, IBAN, correo, teléfono y nombres con tratamiento', () => {
    const r = maskPII('Dña. María López García, DNI 12345678Z, IBAN ES91 2100 0418 4502 0005 1332, tel. 612 345 678, maria@correo.es');
    expect(r.text).not.toMatch(/María|12345678Z|ES91|612|maria@/);
    expect(r.counts).toMatchObject({ NOMBRE: 1, DNI: 1, IBAN: 1, TELEFONO: 1, EMAIL: 1 });
  });
  it('oculta nombres conocidos de clientes', () => {
    expect(maskPII('Reunión con Construcciones Pérez', ['Construcciones Pérez']).text).toBe('Reunión con [NOMBRE]');
  });
  it('no oculta el CIF de una empresa', () => {
    expect(maskPII('CIF B12345678').text).toBe('CIF B12345678');
  });
});

describe('reglas', () => {
  it('clasifica una factura con confianza alta', () => {
    const r = classifyByRules({ ...base, cabinets, text: 'FACTURA nº 12. Base imponible 100,00. IVA 21%. Total a pagar 121,00 €. Vencimiento 30 días.' });
    expect(r.cabinetId).toBe('facturas');
    expect(r.confidence).toBeGreaterThanOrEqual(0.85);
  });
  it('sin coincidencias devuelve confianza 0', () => {
    const r = classifyByRules({ ...base, cabinets, text: 'Lorem ipsum dolor sit amet' });
    expect(r).toMatchObject({ cabinetId: null, confidence: 0 });
  });
  it('marca como sensible lo que huele a RRHH', () => {
    const r = classifyByRules({ ...base, cabinets, text: 'Nómina de octubre. Salario base. Retención IRPF.' });
    expect(r.cabinetId).toBe('rrhh-nominas');
    expect(r.sensitive).toBe(true);
  });
  it('una subcarpeta gana a su padre solo si coinciden sus propias palabras', () => {
    const general = classifyByRules({ ...base, cabinets, text: 'Comunicado a todos los trabajadores sobre vacaciones y seguridad social.' });
    expect(general.cabinetId).toBe('rrhh');
    const baja = classifyByRules({ ...base, cabinets, text: 'Parte de baja por incapacidad temporal del trabajador.' });
    expect(baja.cabinetId).toBe('rrhh-bajas');
    expect(baja.confidence).toBeGreaterThanOrEqual(0.7);
  });
  it('usa lo aprendido por NIF', () => {
    const r = classifyByRules({ ...base, cabinets, text: 'algo', fields: { nif: ['B12345678'] }, learned: new Map([['B12345678', 'contratos']]) });
    expect(r).toMatchObject({ cabinetId: 'contratos', confidence: 0.95 });
  });
  it('ignora lo aprendido si los NIF se contradicen', () => {
    const learned = new Map([['B12345678', 'contratos'], ['A87654321', 'facturas']]);
    const r = classifyByRules({ ...base, cabinets, text: 'nada', fields: { nif: ['B12345678', 'A87654321'] }, learned });
    expect(r.confidence).toBe(0);
  });
  it('detecta el asunto por su referencia', () => {
    const r = classifyByRules({ ...base, cabinets, text: 'En relación con el asunto 2026/045, adjunto...',
      matters: [{ id: 'm1', reference: '2026/045', client_name: '', ai_excluded: true }] });
    expect(r.matterId).toBe('m1');
    expect(r.sensitive).toBe(true);
  });
});

import { makeSnippet } from '../src/routes/documents.js';
describe('fragmentos de búsqueda', () => {
  it('encuentra sin tildes y conserva el texto original', () => {
    expect(makeSnippet('Factura de Papelería Centro SL por material', 'papeleria')).toBe('Factura de «Papelería» Centro SL por material');
  });
  it('marca varias palabras', () => {
    expect(makeSnippet('Contrato de arrendamiento del local', 'arrendamientos local')).toContain('«arrendamiento» del «local»');
  });
});

describe('sugerencia de palabras clave', () => {
  const recibos = [
    'Recibo de la cuota de la comunidad de propietarios Edificio Sol. Derrama del ascensor. Importe 45 euros.',
    'Comunidad de propietarios Edificio Luna: recibo de la cuota trimestral. Derrama por la fachada.',
    'Recibo de cuota ordinaria. Comunidad de propietarios Las Palmeras. Administrador de fincas.',
  ];
  const otros = [
    'Factura nº 7. Base imponible 100. IVA 21 %. Total 121 euros.',
    'Contrato de arrendamiento entre las partes reunidas. Cuota mensual de 700 euros.',
    'Nómina de octubre. Salario base y retención de IRPF.',
  ];
  it('propone términos frecuentes en la carpeta y raros fuera', () => {
    const s = suggestKeywords(recibos, otros, []).map(x => x.keyword);
    console.log(s);
    expect(s).toContain('comunidad de propietarios');
    expect(s).toContain('recibo');
    expect(s).not.toContain('euros');
  });
  it('no repite las que ya tiene ni propone con menos de dos documentos', () => {
    expect(suggestKeywords(recibos, otros, ['recibo']).map(x => x.keyword)).not.toContain('recibo');
    expect(suggestKeywords(recibos.slice(0, 1), otros, [])).toEqual([]);
  });
});
