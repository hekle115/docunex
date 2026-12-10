-- Ajustes de la instalación (edición personal: carpeta caliente, copias de seguridad).
CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
