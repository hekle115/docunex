-- Versión de la lectura de campos: los documentos leídos con una versión anterior se releen al arrancar.
ALTER TABLE documents ADD COLUMN fields_version int NOT NULL DEFAULT 1;
