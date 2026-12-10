// Tipos de organización: archivadores iniciales (con subcarpetas) y cómo se llaman sus expedientes.
// Todo es editable después en Ajustes; esto solo da un punto de partida razonable.

export const SECTOR_IDS = ['despacho', 'asesoria', 'empresa', 'inmobiliaria', 'construccion', 'clinica'] as const;
export type Sector = typeof SECTOR_IDS[number];

export interface Labels {
  /** Singular y plural del expediente: «Asunto»/«Asuntos», «Obra»/«Obras»… */
  matter: string;
  matters: string;
  /** Rótulo del campo de cliente: «Cliente», «Promotor», «Propietario»… */
  client: string;
  /** Ejemplo de referencia para el formulario. */
  example: string;
  /** Mostrar los expedientes en el menú lateral. */
  show: boolean;
}

export interface CabinetSeed {
  slug: string;
  name: string;
  retention_years: number | null; // null = indefinido
  ai_excluded: boolean;
  keywords: string[];
  children?: CabinetSeed[];
}

const cab = (slug: string, name: string, retention_years: number, keywords: string[], extra: Partial<CabinetSeed> = {}): CabinetSeed =>
  ({ slug, name, retention_years, ai_excluded: false, keywords, ...extra });

const facturas = () => cab('facturas', 'Facturas', 6,
  ['factura', 'iva', 'base imponible', 'total a pagar', 'vencimiento', 'proveedor', 'albaran', 'abono']);
const contratos = () => cab('contratos', 'Contratos', 10,
  ['contrato', 'clausula', 'las partes', 'reunidos', 'exponen', 'arrendamiento', 'arrendador', 'arrendatario', 'firmado']);
const correspondencia = () => cab('correspondencia', 'Correspondencia', 3, ['estimado', 'atentamente', 'reclamacion', 'carta', 'comunicacion', 'saludos']);
const otros = () => cab('otros', 'Otros', 4, []);
const rrhh = () => cab('rrhh', 'Recursos humanos', 5,
  ['nomina', 'salario', 'seguridad social', 'irpf', 'trabajador', 'baja medica', 'vacaciones', 'despido'], {
    ai_excluded: true,
    children: [
      cab('rrhh-nominas', 'Nóminas', 5, ['nomina', 'devengos', 'liquido a percibir', 'deducciones'], { ai_excluded: true }),
      cab('rrhh-contratos', 'Contratos laborales', 5, ['contrato de trabajo', 'periodo de prueba', 'jornada', 'categoria profesional'], { ai_excluded: true }),
      cab('rrhh-bajas', 'Bajas y prevención', 5, ['baja medica', 'incapacidad temporal', 'parte de baja', 'mutua', 'prevencion de riesgos'], { ai_excluded: true }),
    ],
  });
const impuestos = () => cab('impuestos', 'Impuestos', 6,
  ['agencia tributaria', 'aeat', 'modelo 303', 'modelo 111', 'modelo 200', 'modelo 390', 'autoliquidacion', 'hacienda', 'requerimiento']);
const bancos = () => cab('bancos', 'Bancos y seguros', 6,
  ['extracto', 'cuenta corriente', 'transferencia', 'prestamo', 'poliza', 'recibo', 'domiciliacion', 'aseguradora']);

export const SECTORS: Record<Sector, { name: string; labels: Labels; cabinets: CabinetSeed[] }> = {
  despacho: {
    name: 'Despacho de abogados',
    labels: { matter: 'Asunto', matters: 'Asuntos', client: 'Cliente', example: '2026/045', show: true },
    cabinets: [
      cab('escritos', 'Escritos y demandas', 6, ['demanda', 'suplico', 'otrosi', 'al juzgado', 'recurso', 'escrito', 'procurador', 'contestacion']),
      cab('notificaciones', 'Notificaciones judiciales', 6,
        ['diligencia de ordenacion', 'auto', 'providencia', 'sentencia', 'decreto', 'notificacion', 'emplazamiento', 'lexnet']),
      facturas(), contratos(),
      cab('poderes', 'Poderes y escrituras', 10, ['poder', 'notario', 'escritura', 'protocolo', 'apoderado', 'otorga']),
      cab('penal-familia', 'Penal y familia', 6,
        ['penal', 'diligencias previas', 'atestado', 'divorcio', 'custodia', 'pension de alimentos', 'violencia'], { ai_excluded: true }),
      cab('correspondencia', 'Correspondencia', 3, ['estimado', 'atentamente', 'carta', 'comunicacion', 'saludos']),
      otros(),
    ],
  },
  asesoria: {
    name: 'Asesoría o gestoría',
    labels: { matter: 'Expediente', matters: 'Expedientes', client: 'Cliente', example: 'CLI-0123', show: true },
    cabinets: [
      cab('fiscal', 'Fiscal', 6, ['agencia tributaria', 'aeat', 'autoliquidacion', 'hacienda', 'requerimiento', 'declaracion'], {
        children: [
          cab('fiscal-iva', 'IVA', 6, ['modelo 303', 'modelo 390', 'iva soportado', 'iva repercutido']),
          cab('fiscal-renta', 'Renta y sociedades', 6, ['modelo 100', 'modelo 200', 'impuesto sobre sociedades', 'irpf', 'renta']),
          cab('fiscal-retenciones', 'Retenciones', 6, ['modelo 111', 'modelo 115', 'modelo 190', 'retenciones']),
        ],
      }),
      cab('laboral', 'Laboral', 5, ['nomina', 'seguridad social', 'tc2', 'rlc', 'rnt', 'contrato de trabajo', 'alta', 'finiquito'], { ai_excluded: true }),
      cab('contabilidad', 'Contabilidad', 6, ['balance', 'libro diario', 'cuenta de perdidas y ganancias', 'asiento', 'mayor', 'amortizacion']),
      cab('mercantil', 'Mercantil', 10, ['registro mercantil', 'escritura', 'cuentas anuales', 'junta general', 'estatutos', 'notario']),
      facturas(), correspondencia(), otros(),
    ],
  },
  empresa: {
    name: 'Empresa (general)',
    labels: { matter: 'Proyecto', matters: 'Proyectos', client: 'Cliente', example: 'P-2026-01', show: true },
    cabinets: [facturas(), contratos(), rrhh(), impuestos(), bancos(), correspondencia(), otros()],
  },
  inmobiliaria: {
    name: 'Inmobiliaria o administración de fincas',
    labels: { matter: 'Inmueble', matters: 'Inmuebles', client: 'Propietario', example: 'MAYOR-12-3B', show: true },
    cabinets: [
      cab('operaciones', 'Compraventas y arras', 10, ['arras', 'compraventa', 'precio de venta', 'reserva', 'comprador', 'vendedor']),
      cab('alquileres', 'Alquileres', 6, ['arrendamiento', 'arrendador', 'arrendatario', 'renta mensual', 'fianza', 'inquilino']),
      cab('registro', 'Escrituras y notas simples', 10, ['nota simple', 'registro de la propiedad', 'escritura', 'catastro', 'referencia catastral', 'finca']),
      cab('certificados', 'Certificados e inspecciones', 10, ['eficiencia energetica', 'cedula de habitabilidad', 'ite', 'iee', 'boletin', 'licencia de primera ocupacion']),
      cab('comunidad', 'Comunidades de propietarios', 6, ['comunidad de propietarios', 'junta', 'acta', 'derrama', 'cuota', 'presidente']),
      facturas(), correspondencia(), otros(),
    ],
  },
  construccion: {
    name: 'Construcción o reformas',
    labels: { matter: 'Obra', matters: 'Obras', client: 'Promotor', example: 'OB-2026-07', show: true },
    cabinets: [
      cab('presupuestos', 'Presupuestos', 6, ['presupuesto', 'mediciones', 'partida', 'precio unitario', 'oferta']),
      cab('certificaciones', 'Certificaciones de obra', 6, ['certificacion', 'a origen', 'certificacion de obra', 'retencion de garantia']),
      facturas(),
      cab('albaranes', 'Albaranes', 6, ['albaran', 'entrega', 'material', 'hormigon', 'transporte']),
      cab('subcontratas', 'Contratos y subcontratas', 10, ['contrato', 'subcontrata', 'subcontratista', 'clausula', 'libro de subcontratacion']),
      cab('seguridad', 'Seguridad y salud', 6, ['plan de seguridad', 'prevencion', 'coordinador de seguridad', 'epi', 'formacion', 'acta de aprobacion']),
      cab('licencias', 'Licencias y permisos', 10, ['licencia de obra', 'ayuntamiento', 'permiso', 'declaracion responsable', 'proyecto basico']),
      otros(),
    ],
  },
  clinica: {
    name: 'Clínica o consulta',
    labels: { matter: 'Historia', matters: 'Historias', client: 'Paciente', example: 'HC-0001', show: true },
    cabinets: [
      cab('informes', 'Informes clínicos', 5, ['informe', 'diagnostico', 'tratamiento', 'exploracion', 'anamnesis', 'evolucion'], { ai_excluded: true }),
      cab('pruebas', 'Pruebas y analíticas', 5, ['analitica', 'hemograma', 'radiografia', 'ecografia', 'resonancia', 'resultado'], { ai_excluded: true }),
      cab('consentimientos', 'Consentimientos', 5, ['consentimiento informado', 'autorizo', 'riesgos', 'revocacion'], { ai_excluded: true }),
      cab('mutuas', 'Mutuas y aseguradoras', 6, ['mutua', 'aseguradora', 'autorizacion', 'volante', 'poliza']),
      facturas(), cab('proveedores', 'Proveedores', 6, ['pedido', 'material sanitario', 'albaran', 'suministro']), otros(),
    ],
  },
};

export function labelsFor(sector: Sector, custom: Partial<Labels> | null | undefined): Labels {
  const base = SECTORS[sector]?.labels ?? SECTORS.empresa.labels;
  const out = { ...base };
  for (const [k, v] of Object.entries(custom ?? {})) {
    if (typeof v === 'boolean' || (typeof v === 'string' && v.trim())) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** Todos los archivadores de un sector en una lista, subcarpetas incluidas. */
export function flatCabinets(sector: Sector): CabinetSeed[] {
  const out: CabinetSeed[] = [];
  const walk = (list: CabinetSeed[]) => { for (const c of list) { out.push(c); walk(c.children ?? []); } };
  walk(SECTORS[sector].cabinets);
  return out;
}
