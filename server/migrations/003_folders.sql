-- Subcarpetas, más tipos de organización y nombres propios para los expedientes.
ALTER TABLE cabinets ADD COLUMN parent_id uuid REFERENCES cabinets(id);
CREATE INDEX cabinets_parent_idx ON cabinets (parent_id);

ALTER TABLE orgs DROP CONSTRAINT orgs_sector_check;
ALTER TABLE orgs ADD CONSTRAINT orgs_sector_check
  CHECK (sector IN ('despacho', 'asesoria', 'empresa', 'inmobiliaria', 'construccion', 'clinica'));
-- Cómo llama cada organización a sus expedientes (asuntos, obras, inmuebles…). Vacío = lo de su sector.
ALTER TABLE orgs ADD COLUMN labels jsonb NOT NULL DEFAULT '{}';
