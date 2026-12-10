-- Años de conservación NULL = el archivador conserva sus documentos indefinidamente.
ALTER TABLE cabinets ALTER COLUMN retention_years DROP NOT NULL;
