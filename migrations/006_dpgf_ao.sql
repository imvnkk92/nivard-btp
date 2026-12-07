-- =====================================================================
-- NIVARD BTP Gestion — Migration 006 : appels d'offres, DPGF, CCTP (Lot 6)
-- Le fichier source importé n'est jamais modifié : chaque export complété
-- est un nouveau fichier versionné.
-- =====================================================================

CREATE TABLE tender (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title             text NOT NULL CHECK (length(trim(title)) > 0),
  reference         text NOT NULL DEFAULT '',
  buyer             text NOT NULL DEFAULT '',
  buyer_type        text NOT NULL DEFAULT '',
  source            text NOT NULL DEFAULT 'manuel',
  url               text NOT NULL DEFAULT '',
  location          text NOT NULL DEFAULT '',
  department        text NOT NULL DEFAULT '',
  publication_date  date,
  deadline          timestamptz,
  visit_info        text NOT NULL DEFAULT '',
  amount_estimated  numeric(14,2),
  status            text NOT NULL DEFAULT 'a_etudier' CHECK (status IN ('a_etudier','a_chiffrer','abandonne','en_preparation','depose','gagne','perdu')),
  score             integer CHECK (score BETWEEN 0 AND 100),
  score_details     jsonb NOT NULL DEFAULT '[]'::jsonb,
  client_id         uuid REFERENCES client(id),
  quote_id          uuid REFERENCES quote(id),
  notes             text NOT NULL DEFAULT '',
  result_notes      text NOT NULL DEFAULT '',
  checklist         jsonb NOT NULL DEFAULT '{}'::jsonb,   -- état des points de contrôle avant dépôt
  submitted_at      timestamptz,
  submitted_by      uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_by        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tender_status_idx ON tender(status, deadline);

CREATE TABLE tender_document (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id     uuid REFERENCES tender(id) ON DELETE CASCADE,
  file_id       uuid NOT NULL REFERENCES stored_file(id),
  doc_type      text NOT NULL CHECK (doc_type IN ('RC','CCTP','CCAP','DPGF','BPU','DQE','AE','plan','autre')),
  original_name text NOT NULL,
  pages         integer,
  text_status   text NOT NULL DEFAULT 'ok' CHECK (text_status IN ('ok','vide','non_supporte')),  -- vide = scan sans texte (OCR non disponible)
  page_texts    jsonb NOT NULL DEFAULT '[]'::jsonb,     -- texte par page (citation des sources)
  analysis      jsonb,
  created_by    uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tender_document_tender_idx ON tender_document(tender_id);

CREATE TABLE cctp_article (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES tender_document(id) ON DELETE CASCADE,
  number       text NOT NULL,
  title        text NOT NULL,
  body         text NOT NULL DEFAULT '',
  page         integer NOT NULL,
  sort         integer NOT NULL,
  facts        jsonb NOT NULL DEFAULT '{}'::jsonb      -- matériaux, performances, contraintes, exclusions (extraits, à vérifier)
);
CREATE INDEX cctp_article_doc_idx ON cctp_article(document_id, sort);

CREATE TABLE dpgf_import (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id     uuid REFERENCES tender(id) ON DELETE SET NULL,
  file_id       uuid NOT NULL REFERENCES stored_file(id),   -- original, jamais modifié
  original_name text NOT NULL,
  template      text NOT NULL DEFAULT 'marche_public' CHECK (template IN ('particulier','professionnel','marche_public')),
  sheets        jsonb NOT NULL DEFAULT '[]'::jsonb,         -- [{name, header_row, columns:{code,designation,unit,quantity,unit_price,total}}]
  status        text NOT NULL DEFAULT 'analyse' CHECK (status IN ('analyse','chiffrage','termine')),
  quote_id      uuid REFERENCES quote(id),
  created_by    uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dpgf_line (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id        uuid NOT NULL REFERENCES dpgf_import(id) ON DELETE CASCADE,
  sort             integer NOT NULL,
  sheet_name       text NOT NULL,
  row_number       integer NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('section','item','total','text')),
  level            smallint NOT NULL DEFAULT 1,
  code             text NOT NULL DEFAULT '',
  designation      text NOT NULL DEFAULT '',
  unit_raw         text NOT NULL DEFAULT '',
  unit_code        text REFERENCES unit(code),
  quantity_source  numeric(14,4),          -- quantité lue dans le fichier
  quantity         numeric(14,4),          -- quantité retenue (validée)
  source_unit_price numeric(14,4),         -- PU déjà présent dans le fichier
  source_total     numeric(14,2),
  unit_price       numeric(14,4),          -- PU proposé / validé
  price_source     text NOT NULL DEFAULT 'aucun' CHECK (price_source IN ('bibliotheque','manuel','fichier','aucun')),
  price_item_id    uuid REFERENCES price_item(id) ON DELETE SET NULL,
  match_score      numeric(5,3),
  suggestions      jsonb NOT NULL DEFAULT '[]'::jsonb,
  unit_cost        numeric(14,4),          -- prix de revient unitaire (ouvrage retenu)
  cost_by_kind     jsonb,
  hours_per_unit   numeric(10,4),
  validated        boolean NOT NULL DEFAULT false,
  cctp_article_id  uuid REFERENCES cctp_article(id) ON DELETE SET NULL,
  alerts           text[] NOT NULL DEFAULT '{}',
  note             text NOT NULL DEFAULT '',
  UNIQUE (import_id, sheet_name, row_number)
);
CREATE INDEX dpgf_line_import_idx ON dpgf_line(import_id, sort);

CREATE TABLE dpgf_export (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id   uuid NOT NULL REFERENCES dpgf_import(id) ON DELETE CASCADE,
  version     integer NOT NULL,
  file_id     uuid NOT NULL REFERENCES stored_file(id),
  total_ht    numeric(14,2) NOT NULL,
  created_by  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (import_id, version)
);
