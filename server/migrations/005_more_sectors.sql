-- Más tipos de organización.
ALTER TABLE orgs DROP CONSTRAINT orgs_sector_check;
ALTER TABLE orgs ADD CONSTRAINT orgs_sector_check CHECK (sector IN (
  'despacho', 'asesoria', 'empresa', 'inmobiliaria', 'fincas', 'construccion', 'clinica', 'residencia',
  'colegio', 'academia', 'taller', 'transporte', 'hosteleria', 'comercio', 'asociacion'));
