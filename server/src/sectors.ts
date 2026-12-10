// Tipos de organización: archivadores iniciales (con subcarpetas) y cómo se llaman sus expedientes.
// Todo es editable después en Ajustes; esto solo da un punto de partida razonable.

export const SECTOR_IDS = [
  'despacho', 'asesoria', 'empresa', 'inmobiliaria', 'fincas', 'construccion', 'clinica', 'residencia',
  'colegio', 'academia', 'taller', 'transporte', 'hosteleria', 'comercio', 'asociacion',
] as const;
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

const cab = (slug: string, name: string, retention_years: number | null, keywords: string[], extra: Partial<CabinetSeed> = {}): CabinetSeed =>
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
const proveedores = () => cab('proveedores', 'Proveedores y albaranes', 6, ['albaran', 'pedido', 'proveedor', 'entrega', 'suministro', 'nota de entrega']);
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
    name: 'Inmobiliaria',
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
  fincas: {
    name: 'Administración de fincas',
    labels: { matter: 'Comunidad', matters: 'Comunidades', client: 'Presidente', example: 'CP-MAYOR-12', show: true },
    cabinets: [
      // Los libros de actas se conservan siempre.
      cab('actas', 'Actas y juntas', null, ['acta', 'junta ordinaria', 'junta extraordinaria', 'orden del dia', 'convocatoria', 'acuerdos', 'libro de actas']),
      cab('cuotas', 'Cuotas y recibos', 6, ['cuota', 'recibo', 'coeficiente', 'cuota ordinaria', 'remesa', 'domiciliacion']),
      cab('presupuestos', 'Presupuestos y derramas', 6, ['presupuesto anual', 'derrama', 'fondo de reserva', 'liquidacion', 'cuentas de la comunidad']),
      cab('morosidad', 'Morosidad y reclamaciones', 6, ['moroso', 'deuda', 'reclamacion de cantidad', 'monitorio', 'requerimiento de pago', 'certificado de deuda']),
      cab('mantenimiento', 'Mantenimiento e inspecciones', 10, ['ascensor', 'contrato de mantenimiento', 'ite', 'iee', 'revision', 'extintores', 'caldera', 'inspeccion tecnica']),
      cab('seguros', 'Seguros y siniestros', 6, ['poliza', 'siniestro', 'aseguradora', 'parte', 'peritacion', 'daños por agua']),
      facturas(), correspondencia(), otros(),
    ],
  },
  residencia: {
    name: 'Residencia o centro de mayores',
    labels: { matter: 'Residente', matters: 'Residentes', client: 'Familiar de referencia', example: 'RES-0042', show: true },
    cabinets: [
      cab('expedientes', 'Expedientes de residentes', 5, ['contrato de ingreso', 'ingreso', 'valoracion', 'grado de dependencia', 'documento de identidad', 'tarjeta sanitaria'], { ai_excluded: true }),
      cab('informes', 'Informes médicos y de enfermería', 5, ['informe medico', 'medicacion', 'pauta', 'enfermeria', 'plan de cuidados', 'diagnostico'], { ai_excluded: true }),
      cab('consentimientos', 'Consentimientos y autorizaciones', 5, ['consentimiento', 'autorizo', 'tutor', 'representante legal', 'sujeciones'], { ai_excluded: true }),
      cab('dependencia', 'Dependencia y plazas concertadas', 6, ['ley de dependencia', 'programa individual de atencion', 'prestacion', 'servicios sociales', 'plaza concertada', 'copago']),
      cab('inspeccion', 'Inspección y licencias', 10, ['inspeccion', 'acreditacion', 'autorizacion de funcionamiento', 'consejeria', 'acta de inspeccion']),
      rrhh(), facturas(), proveedores(), otros(),
    ],
  },
  colegio: {
    name: 'Colegio o centro educativo',
    labels: { matter: 'Alumno', matters: 'Alumnos', client: 'Familia', example: 'AL-2026-0123', show: true },
    cabinets: [
      cab('secretaria', 'Secretaría y matrícula', 6, ['matricula', 'solicitud de admision', 'inscripcion', 'libro de familia', 'empadronamiento', 'reserva de plaza'], { ai_excluded: true }),
      // El expediente académico y las actas se conservan siempre.
      cab('expedientes', 'Expedientes académicos', null, ['expediente academico', 'historial academico', 'boletin de notas', 'calificaciones', 'informe de evaluacion', 'traslado de expediente'], {
        ai_excluded: true,
        children: [
          cab('actas', 'Actas de evaluación', null, ['acta de evaluacion', 'sesion de evaluacion', 'calificaciones finales', 'promocion', 'titulacion'], { ai_excluded: true }),
        ],
      }),
      cab('autorizaciones', 'Autorizaciones de familias', 4, ['autorizacion', 'autorizo', 'excursion', 'salida', 'derechos de imagen', 'padre, madre o tutor'], { ai_excluded: true }),
      cab('becas', 'Becas y ayudas', 6, ['beca', 'ayuda', 'comedor', 'libros de texto', 'resolucion de concesion', 'bonificacion']),
      cab('actividades', 'Comedor y actividades', 4, ['comedor escolar', 'menu', 'extraescolar', 'actividad', 'transporte escolar', 'cuota mensual']),
      cab('administracion', 'Inspección y administración', 10, ['consejeria de educacion', 'inspeccion educativa', 'programacion general anual', 'memoria anual', 'circular', 'consejo escolar']),
      rrhh(), facturas(), correspondencia(), otros(),
    ],
  },
  academia: {
    name: 'Academia o centro de formación',
    labels: { matter: 'Curso', matters: 'Cursos', client: 'Empresa o alumno', example: 'CUR-2026-08', show: true },
    cabinets: [
      cab('inscripciones', 'Inscripciones de alumnos', 5, ['inscripcion', 'matricula', 'ficha del alumno', 'datos personales', 'forma de pago'], { ai_excluded: true }),
      cab('diplomas', 'Diplomas y certificados', null, ['diploma', 'certificado de aprovechamiento', 'certificado de asistencia', 'horas lectivas', 'calificacion']),
      cab('bonificada', 'Formación bonificada', 6, ['fundae', 'formacion programada', 'bonificacion', 'credito de formacion', 'comunicacion de inicio', 'rlt']),
      cab('asistencia', 'Control de asistencia', 5, ['hoja de firmas', 'asistencia', 'control horario', 'sesion', 'firma del alumno']),
      contratos(), facturas(), rrhh(), otros(),
    ],
  },
  taller: {
    name: 'Taller mecánico',
    labels: { matter: 'Vehículo', matters: 'Vehículos', client: 'Cliente', example: '1234-ABC', show: true },
    cabinets: [
      cab('ordenes', 'Órdenes de reparación', 5, ['orden de reparacion', 'resguardo de deposito', 'matricula', 'kilometros', 'averia', 'bastidor']),
      cab('presupuestos', 'Presupuestos', 5, ['presupuesto', 'mano de obra', 'recambios', 'horas de trabajo', 'aceptacion del presupuesto']),
      cab('garantias', 'Garantías', 3, ['garantia', 'pieza sustituida', 'reclamacion', 'defecto']),
      cab('itv', 'ITV y documentación de vehículos', 4, ['itv', 'ficha tecnica', 'permiso de circulacion', 'inspeccion tecnica de vehiculos']),
      facturas(), cab('recambios', 'Proveedores de recambios', 6, ['albaran', 'recambios', 'pedido', 'referencia', 'neumaticos']),
      rrhh(), otros(),
    ],
  },
  transporte: {
    name: 'Transporte y logística',
    labels: { matter: 'Vehículo', matters: 'Flota', client: 'Cliente', example: '1234-ABC', show: true },
    cabinets: [
      cab('portes', 'Albaranes y cartas de porte', 6, ['cmr', 'carta de porte', 'albaran', 'remitente', 'destinatario', 'mercancia', 'conforme']),
      cab('vehiculos', 'Vehículos', 6, ['itv', 'tarjeta de transporte', 'ficha tecnica', 'permiso de circulacion', 'tacografo', 'leasing']),
      cab('conductores', 'Conductores', 5, ['permiso de conducir', 'cap', 'tarjeta de conductor', 'descansos', 'formacion'], { ai_excluded: true }),
      cab('seguros', 'Seguros y siniestros', 6, ['poliza', 'siniestro', 'parte amistoso', 'aseguradora', 'mercancia asegurada']),
      cab('sanciones', 'Multas y sanciones', 5, ['sancion', 'denuncia', 'multa', 'dgt', 'expediente sancionador', 'pliego de descargos']),
      facturas(), impuestos(), rrhh(), otros(),
    ],
  },
  hosteleria: {
    name: 'Hostelería y restauración',
    labels: { matter: 'Evento', matters: 'Eventos', client: 'Cliente', example: 'EV-2026-15', show: false },
    cabinets: [
      cab('sanidad', 'Sanidad y APPCC', 4, ['appcc', 'alergenos', 'registro de temperaturas', 'control de plagas', 'desinsectacion', 'manipulador de alimentos', 'inspeccion sanitaria']),
      cab('licencias', 'Licencias y permisos', 10, ['licencia de actividad', 'terraza', 'aforo', 'ayuntamiento', 'declaracion responsable']),
      cab('eventos', 'Reservas y eventos', 3, ['reserva', 'evento', 'menu', 'comensales', 'señal', 'banquete']),
      facturas(), proveedores(), rrhh(), impuestos(), bancos(), otros(),
    ],
  },
  comercio: {
    name: 'Comercio o tienda',
    labels: { matter: 'Pedido', matters: 'Pedidos', client: 'Cliente', example: 'PED-2026-031', show: false },
    cabinets: [
      cab('caja', 'Tickets y cierres de caja', 6, ['cierre de caja', 'arqueo', 'ticket', 'tpv', 'datafono', 'z de caja']),
      cab('devoluciones', 'Devoluciones y garantías', 3, ['devolucion', 'garantia', 'reembolso', 'cambio', 'hoja de reclamaciones']),
      facturas(), proveedores(), rrhh(), impuestos(), bancos(), otros(),
    ],
  },
  asociacion: {
    name: 'Asociación, fundación u ONG',
    labels: { matter: 'Proyecto', matters: 'Proyectos', client: 'Financiador', example: 'PR-2026-03', show: true },
    cabinets: [
      cab('actas', 'Actas, estatutos y libros', null, ['acta', 'asamblea general', 'junta directiva', 'estatutos', 'libro de socios', 'registro de asociaciones']),
      cab('socios', 'Socios y donantes', 6, ['alta de socio', 'cuota de socio', 'donacion', 'certificado de donacion', 'modelo 182', 'baja de socio']),
      cab('subvenciones', 'Subvenciones', 10, ['subvencion', 'convocatoria', 'resolucion de concesion', 'justificacion', 'memoria economica', 'bases reguladoras']),
      cab('voluntariado', 'Voluntariado', 5, ['voluntario', 'acuerdo de incorporacion', 'seguro de voluntariado', 'certificado de voluntariado'], { ai_excluded: true }),
      facturas(), bancos(), impuestos(), correspondencia(), otros(),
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
