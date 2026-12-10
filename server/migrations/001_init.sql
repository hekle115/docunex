-- DocuOrd: esquema inicial. Cada tabla de datos lleva org_id: todo se filtra por organización.
-- Quita tildes para que «papeleria» encuentre «Papelería» (sin extensiones, vale también en PGlite).
CREATE FUNCTION legajo_unaccent(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT translate(lower(coalesce(t, '')), 'áàäâéèëêíìïîóòöôúùüûñç', 'aaaaeeeeiiiioooouuuunc') $$;

CREATE TABLE orgs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  sector        text NOT NULL CHECK (sector IN ('despacho', 'empresa')),
  ai_mode       text NOT NULL DEFAULT 'rules' CHECK (ai_mode IN ('rules', 'mixed')),
  ai_threshold  real NOT NULL DEFAULT 0.7 CHECK (ai_threshold BETWEEN 0 AND 1),
  tax_id        text NOT NULL DEFAULT '',   -- NIF/CIF propio: no se aprende como emisor
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email          text NOT NULL,
  name           text NOT NULL,
  role           text NOT NULL CHECK (role IN ('admin', 'editor', 'lector')),
  password_hash  text NOT NULL,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cabinets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  slug             text NOT NULL,
  name             text NOT NULL,
  retention_years  integer NOT NULL DEFAULT 6 CHECK (retention_years BETWEEN 0 AND 100),
  ai_excluded      boolean NOT NULL DEFAULT false,
  keywords         text[] NOT NULL DEFAULT '{}',
  position         integer NOT NULL DEFAULT 0,
  UNIQUE (org_id, slug)
);

-- Asuntos o expedientes (despachos). restricted = solo sus miembros y los administradores los ven.
CREATE TABLE matters (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  reference    text NOT NULL,
  title        text NOT NULL,
  client_name  text NOT NULL DEFAULT '',
  restricted   boolean NOT NULL DEFAULT false,
  ai_excluded  boolean NOT NULL DEFAULT false,
  closed       boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, reference)
);

CREATE TABLE matter_members (
  matter_id  uuid NOT NULL REFERENCES matters(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (matter_id, user_id)
);

CREATE TABLE documents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  cabinet_id       uuid REFERENCES cabinets(id) ON DELETE SET NULL,  -- NULL = bandeja «Por confirmar»
  matter_id        uuid REFERENCES matters(id) ON DELETE SET NULL,
  title            text NOT NULL,
  status           text NOT NULL DEFAULT 'borrador'
                   CHECK (status IN ('borrador', 'revision', 'aprobado', 'rechazado')),
  fields           jsonb NOT NULL DEFAULT '{}',
  confidence       real,
  classification   jsonb NOT NULL DEFAULT '{}',  -- sugerencia, motivo y si se usó la IA
  classified_by    text NOT NULL DEFAULT 'rules' CHECK (classified_by IN ('rules', 'ai', 'manual')),
  source           text NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'carpeta', 'correo')),
  sha256           text NOT NULL,
  current_version  integer NOT NULL DEFAULT 1,
  text             text NOT NULL DEFAULT '',
  doc_date         date,
  retain_until     date,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  tsv              tsvector GENERATED ALWAYS AS (
                     setweight(to_tsvector('spanish', legajo_unaccent(title)), 'A') ||
                     setweight(to_tsvector('spanish', legajo_unaccent(text)), 'B')
                   ) STORED
);
CREATE INDEX documents_org_idx ON documents (org_id, cabinet_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX documents_tsv_idx ON documents USING gin (tsv);
CREATE UNIQUE INDEX documents_sha_uq ON documents (org_id, sha256) WHERE deleted_at IS NULL;

CREATE TABLE document_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version      integer NOT NULL,
  filename     text NOT NULL,
  mime         text NOT NULL,
  size_bytes   bigint NOT NULL,
  storage_key  text NOT NULL,
  sha256       text NOT NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);

-- Historial visible en cada documento (cambios de estado, reclasificaciones, versiones).
CREATE TABLE document_events (
  id           bigserial PRIMARY KEY,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  kind         text NOT NULL,
  detail       jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX document_events_doc_idx ON document_events (document_id, id);

-- Lo aprendido de las correcciones: un NIF/CIF emisor lleva a un archivador.
CREATE TABLE learned_rules (
  org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('nif', 'sender')),
  value       text NOT NULL,
  cabinet_id  uuid NOT NULL REFERENCES cabinets(id) ON DELETE CASCADE,
  hits        integer NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, kind, value)
);

-- Registro de auditoría: accesos, cambios y cada envío a la IA. Solo se inserta.
CREATE TABLE audit_log (
  id           bigserial PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,
  target_type  text,
  target_id    text,
  detail       jsonb NOT NULL DEFAULT '{}',
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_org_idx ON audit_log (org_id, id DESC);
