export interface DefaultCabinet {
  slug: string;
  name: string;
  retention_years: number;
  ai_excluded: boolean;
  keywords: string[];
}

const common: DefaultCabinet[] = [
  { slug: 'facturas', name: 'Facturas', retention_years: 6, ai_excluded: false,
    keywords: ['factura', 'iva', 'base imponible', 'total a pagar', 'vencimiento', 'proveedor', 'albaran', 'abono'] },
  { slug: 'contratos', name: 'Contratos', retention_years: 10, ai_excluded: false,
    keywords: ['contrato', 'clausula', 'las partes', 'reunidos', 'exponen', 'arrendamiento', 'arrendador', 'arrendatario', 'firmado'] },
];

export const DEFAULT_CABINETS: Record<'empresa' | 'despacho', DefaultCabinet[]> = {
  empresa: [
    ...common,
    { slug: 'rrhh', name: 'Recursos humanos', retention_years: 5, ai_excluded: true,
      keywords: ['nomina', 'salario', 'seguridad social', 'irpf', 'trabajador', 'baja medica', 'vacaciones', 'despido'] },
    { slug: 'correspondencia', name: 'Correspondencia', retention_years: 3, ai_excluded: false,
      keywords: ['estimado', 'atentamente', 'reclamacion', 'carta', 'comunicacion', 'saludos'] },
    { slug: 'otros', name: 'Otros', retention_years: 4, ai_excluded: false, keywords: [] },
  ],
  despacho: [
    { slug: 'escritos', name: 'Escritos y demandas', retention_years: 6, ai_excluded: false,
      keywords: ['demanda', 'suplico', 'otrosi', 'al juzgado', 'recurso', 'escrito', 'procurador', 'contestacion'] },
    { slug: 'notificaciones', name: 'Notificaciones judiciales', retention_years: 6, ai_excluded: false,
      keywords: ['diligencia de ordenacion', 'auto', 'providencia', 'sentencia', 'decreto', 'notificacion', 'emplazamiento', 'lexnet'] },
    ...common,
    { slug: 'poderes', name: 'Poderes y escrituras', retention_years: 10, ai_excluded: false,
      keywords: ['poder', 'notario', 'escritura', 'protocolo', 'apoderado', 'otorga'] },
    { slug: 'penal-familia', name: 'Penal y familia', retention_years: 6, ai_excluded: true,
      keywords: ['penal', 'diligencias previas', 'atestado', 'divorcio', 'custodia', 'pension de alimentos', 'violencia'] },
    { slug: 'correspondencia', name: 'Correspondencia', retention_years: 3, ai_excluded: false,
      keywords: ['estimado', 'atentamente', 'carta', 'comunicacion', 'saludos'] },
    { slug: 'otros', name: 'Otros', retention_years: 4, ai_excluded: false, keywords: [] },
  ],
};
