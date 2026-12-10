import { describe, expect, it } from 'vitest';
import { extractFields, guessIssuer, issuerName, parseEuro, repairedNifs } from '../src/classify/fields.js';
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
    expect(issuerName('Servicios Técnicos Ofiprint SL\nCIF: B76543210\nC/ Mayor 12, 28001 Madrid', 'B76543210')).toBe('Servicios Técnicos Ofiprint SL');
    expect(issuerName('FACTURA\nCIF: B76543210', 'B76543210')).toBeUndefined();
  });
  it('encuentra el emisor aunque no esté junto a su NIF', () => {
    // Por la forma jurídica, saltando el bloque del cliente y el nombre propio.
    const t = 'FACTURA\nCliente:\nDistribuciones Mar SL\nC/ Sol 1\n\nReformas Hermanos Gil S.L.\nPol. Ind. Norte, nave 3\nTotal 100,00';
    expect(guessIssuer(t, { ownName: 'Distribuciones Mar SL' })).toBe('Reformas Hermanos Gil S.L.');
    expect(guessIssuer('Distribuciones Mar SL\nOficinas Centro SA', { ownName: 'Distribuciones Mar S.L.' })).toBe('Oficinas Centro SA');
    expect(guessIssuer('Proveedor: Electricidad Ruiz, CIF B12345678\nTotal 5,00')).toBe('Electricidad Ruiz');
    expect(guessIssuer('Inscrita en el Registro Mercantil de Madrid SL\nTotal 5,00')).toBeUndefined();
    expect(guessIssuer('Gracias por su compra')).toBeUndefined();
  });
  it('repara el NIF que el OCR lee mal', () => {
    expect(repairedNifs('CIF: 123456787')).toContain('12345678Z');
    expect(extractFields('NIF: 123456787').nif).toContain('12345678Z');
  });
  it('lee el número de factura en sus formas habituales', () => {
    expect(extractFields('FACTURA\nNº factura: A-2026/301').numero).toBe('A-2026/301');
    expect(extractFields('FACTURA\nNO factura: B-88\nFecha: 14/11/2026').numero).toBe('B-88');
    expect(extractFields('Número de factura 2026-0042').numero).toBe('2026-0042');
    expect(extractFields('Factura nº 77. Total 10,00 €').numero).toBe('77');
    expect(extractFields('Factura: F123').numero).toBe('F123');
    expect(extractFields('FACTURA\nFecha: 14/11/2026').numero).toBeUndefined();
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
  describe('carpeta de una persona', () => {
    // «Juan Pérez» con su DNI, y dentro sus facturas y recibos; además el archivador general de facturas.
    const people: CabinetRule[] = [
      ...cabinets,
      { id: 'juan', slug: 'juan', name: 'Juan Pérez', keywords: ['12.345.678-Z', 'juan perez'], ai_excluded: false, parent_id: null },
      { id: 'juan-fact', slug: 'juan-fact', name: 'Facturas', keywords: ['factura'], ai_excluded: false, parent_id: 'juan' },
      { id: 'juan-rec', slug: 'juan-rec', name: 'Recibos', keywords: ['recibo'], ai_excluded: false, parent_id: 'juan' },
    ];
    it('lleva sus facturas a su carpeta, aunque el DNI venga escrito de otra forma', () => {
      const r = classifyByRules({ ...base, cabinets: people, text: 'FACTURA nº 7. Cliente: J. Pérez, DNI 12345678Z. Base imponible 100,00. Total 121,00 €' });
      expect(r.cabinetId).toBe('juan-fact');
      expect(r.confidence).toBeGreaterThanOrEqual(0.85);
    });
    it('un documento suyo de otro tipo va a su carpeta y no al archivador general', () => {
      const r = classifyByRules({ ...base, cabinets: people, text: 'Nómina de octubre. Salario base. Retención IRPF. Trabajador: 12 345 678 Z' });
      expect(r.cabinetId).toBe('juan');
    });
    it('gana a lo aprendido de otro archivador', () => {
      const r = classifyByRules({ ...base, cabinets: people, text: 'Recibo de luz. Titular 12345678-Z', fields: { nif: ['A11111111'] },
        learned: new Map([['A11111111', 'facturas']]) });
      expect(r.cabinetId).toBe('juan-rec');
    });
    it('lo aprendido no lleva a la carpeta de otra persona', () => {
      const r = classifyByRules({ ...base, cabinets: people, text: 'FACTURA nº 9. Cliente: Pedro Gil, DNI 87654321X. Base imponible 100,00. Total 121,00 €',
        fields: { nif: ['A11111111'] }, learned: new Map([['A11111111', 'juan-fact']]) });
      expect(r.cabinetId).toBe('facturas');
    });
    it('dentro de su carpeta sí usa lo aprendido', () => {
      const r = classifyByRules({ ...base, cabinets: people, text: 'Documento de 12345678Z', fields: { nif: ['A11111111', '12345678Z'] },
        learned: new Map([['A11111111', 'juan-rec']]) });
      expect(r).toMatchObject({ cabinetId: 'juan-rec', confidence: 0.95 });
    });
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

describe('sectores', () => {
  const ruleSet = (sector: keyof typeof SECTORS): CabinetRule[] => {
    const parent = new Map<string, string>();
    const walk = (list: typeof SECTORS.empresa.cabinets) => { for (const c of list) for (const ch of c.children ?? []) { parent.set(ch.slug, c.slug); walk([ch]); } };
    walk(SECTORS[sector].cabinets);
    return flatCabinets(sector).map(c => ({ ...c, id: c.slug, parent_id: parent.get(c.slug) ?? null }));
  };
  it('cada sector tiene archivadores con nombres únicos y palabras clave', () => {
    for (const id of Object.keys(SECTORS) as Array<keyof typeof SECTORS>) {
      const all = flatCabinets(id);
      expect(new Set(all.map(c => c.slug)).size, id).toBe(all.length);
      expect(all.some(c => c.slug === 'otros'), id).toBe(true);
      for (const c of all) if (c.slug !== 'otros') expect(c.keywords.length, `${id}/${c.slug}`).toBeGreaterThan(2);
    }
  });
  it.each([
    ['colegio', 'ACTA DE EVALUACIÓN - Sesión de evaluación final. Calificaciones finales del grupo 3º B. Promoción.', 'actas'],
    ['colegio', 'Autorización para la excursión al museo. Yo, padre, madre o tutor, autorizo a mi hijo...', 'autorizaciones'],
    ['fincas', 'ACTA DE LA JUNTA ORDINARIA de la comunidad de propietarios. Orden del día: 1. Aprobación de cuentas', 'actas'],
    ['taller', 'ORDEN DE REPARACIÓN nº 554. Matrícula 1234-ABC. Kilómetros: 85.000. Avería: ruido en el embrague', 'ordenes'],
    ['transporte', 'CMR - Carta de porte internacional. Remitente: ... Destinatario: ... Mercancía: 12 palets', 'portes'],
    ['hosteleria', 'Plan APPCC. Registro de temperaturas de cámaras. Control de plagas: desinsectación trimestral', 'sanidad'],
    ['asociacion', 'Resolución de concesión de la subvención. Convocatoria 2026. Plazo de justificación: memoria económica', 'subvenciones'],
    ['residencia', 'Programa individual de atención (Ley de dependencia). Prestación vinculada al servicio. Servicios sociales', 'dependencia'],
    ['academia', 'Comunicación de inicio del grupo en FUNDAE. Formación programada por las empresas. Bonificación', 'bonificada'],
  ] as const)('%s: clasifica bien un documento típico (%#)', (sector, text, expected) => {
    expect(classifyByRules({ ...base, text, cabinets: ruleSet(sector) }).cabinetId).toBe(expected);
  });
  it('expedientes académicos y actas se conservan siempre', () => {
    const c = flatCabinets('colegio');
    expect(c.find(x => x.slug === 'expedientes')?.retention_years).toBeNull();
    expect(c.find(x => x.slug === 'actas')?.retention_years).toBeNull();
  });
});
