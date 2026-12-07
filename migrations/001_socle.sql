-- =====================================================================
-- NIVARD BTP Gestion — Migration 001 : socle (Lot 1)
-- Utilisateurs, rôles/permissions, sessions, audit, paramètres
-- entreprise, taux de TVA, unités, numérotation, fichiers.
-- Les montants sont stockés en NUMERIC (jamais en float).
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid()

-- ---------- Utilisateurs & rôles ----------
CREATE TABLE app_user (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text NOT NULL,
  full_name        text NOT NULL,
  role             text NOT NULL CHECK (role IN ('admin','direction','administratif','conducteur','consultation')),
  password_hash    text NOT NULL,
  is_active        boolean NOT NULL DEFAULT true,
  must_change_pwd  boolean NOT NULL DEFAULT false,
  failed_logins    integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  hourly_cost      numeric(10,2),               -- coût horaire chargé (Lot 4)
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_email_uq ON app_user (lower(email));

-- Permissions par fonctionnalité, modifiables par l'administrateur
CREATE TABLE role_permission (
  role        text NOT NULL CHECK (role IN ('admin','direction','administratif','conducteur','consultation')),
  permission  text NOT NULL,
  PRIMARY KEY (role, permission)
);

-- ---------- Sessions ----------
CREATE TABLE user_session (
  id_hash      text PRIMARY KEY,                -- SHA-256 du jeton (jeton brut jamais stocké)
  user_id      uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ip           text,
  user_agent   text
);
CREATE INDEX user_session_user_idx ON user_session(user_id);

-- ---------- Journal d'audit (append-only) ----------
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  user_id     uuid REFERENCES app_user(id) ON DELETE SET NULL,
  action      text NOT NULL,                    -- ex : auth.login, settings.update
  entity      text,
  entity_id   text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          text
);
CREATE INDEX audit_log_at_idx ON audit_log(at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log(entity, entity_id);

-- Interdit toute modification / suppression du journal
CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Le journal d''audit est en lecture seule';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();

-- ---------- Fichiers (logo, pièces jointes, PDF générés…) ----------
CREATE TABLE stored_file (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  original_name text NOT NULL,
  storage_key   text NOT NULL UNIQUE,           -- nom aléatoire sur disque
  mime_type     text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 0),
  sha256        text NOT NULL,
  category      text NOT NULL,                  -- logo, piece_jointe, pdf_genere…
  uploaded_by   uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- Paramètres de l'entreprise (une seule ligne) ----------
CREATE TABLE company_settings (
  id                     smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  legal_name             text NOT NULL DEFAULT '',
  legal_form             text NOT NULL DEFAULT 'SARL',
  share_capital          text NOT NULL DEFAULT '',
  siret                  text NOT NULL DEFAULT '',
  ape_code               text NOT NULL DEFAULT '',
  rcs                    text NOT NULL DEFAULT '',
  vat_number             text NOT NULL DEFAULT '',
  address_line1          text NOT NULL DEFAULT '',
  address_line2          text NOT NULL DEFAULT '',
  postal_code            text NOT NULL DEFAULT '',
  city                   text NOT NULL DEFAULT '',
  country                text NOT NULL DEFAULT 'France',
  phone                  text NOT NULL DEFAULT '',
  email                  text NOT NULL DEFAULT '',
  website                text NOT NULL DEFAULT '',
  manager_name           text NOT NULL DEFAULT '',
  logo_file_id           uuid REFERENCES stored_file(id) ON DELETE SET NULL,
  bank_name              text NOT NULL DEFAULT '',
  iban                   text NOT NULL DEFAULT '',
  bic                    text NOT NULL DEFAULT '',
  -- Assurances (mentions obligatoires BTP : décennale)
  insurer_name           text NOT NULL DEFAULT '',
  insurance_policy       text NOT NULL DEFAULT '',
  insurance_coverage     text NOT NULL DEFAULT '',
  -- Valeurs par défaut des documents
  default_vat_rate       numeric(5,2) NOT NULL DEFAULT 20.00,
  quote_validity_days    integer NOT NULL DEFAULT 30 CHECK (quote_validity_days > 0),
  payment_terms          text NOT NULL DEFAULT 'Paiement à 30 jours date de facture.',
  late_penalty_text      text NOT NULL DEFAULT 'Pénalités de retard : trois fois le taux d''intérêt légal. Indemnité forfaitaire pour frais de recouvrement : 40 €.',
  general_conditions     text NOT NULL DEFAULT '',
  quote_footer           text NOT NULL DEFAULT '',
  invoice_footer         text NOT NULL DEFAULT '',
  -- Paramètres de chiffrage par défaut (Lot 2)
  default_hourly_rate    numeric(10,2) NOT NULL DEFAULT 45.00,
  default_site_costs_pct numeric(6,3) NOT NULL DEFAULT 0,
  default_overhead_pct   numeric(6,3) NOT NULL DEFAULT 0,
  default_margin_pct     numeric(6,3) NOT NULL DEFAULT 20,
  min_margin_alert_pct   numeric(6,3) NOT NULL DEFAULT 10,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid REFERENCES app_user(id) ON DELETE SET NULL
);
INSERT INTO company_settings (id) VALUES (1);

-- ---------- Taux de TVA ----------
CREATE TABLE vat_rate (
  id          serial PRIMARY KEY,
  rate        numeric(5,2) NOT NULL UNIQUE CHECK (rate >= 0 AND rate < 100),
  label       text NOT NULL,
  legal_note  text NOT NULL DEFAULT '',          -- mention à imprimer (ex. attestation TVA réduite)
  is_active   boolean NOT NULL DEFAULT true
);
INSERT INTO vat_rate (rate, label, legal_note) VALUES
  (20.00, 'TVA 20 % (taux normal)', ''),
  (10.00, 'TVA 10 % (travaux d''amélioration logement > 2 ans)', 'Taux réduit sous réserve de l''attestation simplifiée du client.'),
  (5.50,  'TVA 5,5 % (rénovation énergétique)', 'Taux réduit sous réserve de l''attestation simplifiée du client.'),
  (0.00,  'Autoliquidation / exonération', 'Autoliquidation - article 283-2 nonies du CGI.');

-- ---------- Unités ----------
CREATE TABLE unit (
  code        text PRIMARY KEY,
  label       text NOT NULL,
  decimals    smallint NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 4),
  is_active   boolean NOT NULL DEFAULT true
);
INSERT INTO unit (code, label, decimals) VALUES
  ('u','Unité',0), ('ens','Ensemble',0), ('ft','Forfait',0),
  ('m²','Mètre carré',2), ('ml','Mètre linéaire',2), ('m³','Mètre cube',3),
  ('kg','Kilogramme',2), ('t','Tonne',3), ('h','Heure',2), ('j','Jour',2), ('l','Litre',2);

-- ---------- Numérotation chronologique sans trou ----------
CREATE TABLE document_sequence (
  doc_type     text NOT NULL,                  -- devis, facture, avoir, commande, situation…
  year         integer NOT NULL,
  prefix       text NOT NULL,
  padding      smallint NOT NULL DEFAULT 4,
  last_number  integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  PRIMARY KEY (doc_type, year)
);
CREATE TABLE document_sequence_config (
  doc_type  text PRIMARY KEY,
  prefix    text NOT NULL,
  padding   smallint NOT NULL DEFAULT 4 CHECK (padding BETWEEN 3 AND 8),
  label     text NOT NULL
);
INSERT INTO document_sequence_config (doc_type, prefix, label) VALUES
  ('devis','D','Devis'), ('facture','F','Facture'), ('avoir','AV','Avoir'),
  ('commande','BC','Bon de commande'), ('situation','S','Situation de travaux'),
  ('avenant','AVT','Avenant');

-- ---------- Corps d'état (référentiel partagé, utilisé dès le Lot 2) ----------
CREATE TABLE trade (
  code   text PRIMARY KEY,
  label  text NOT NULL,
  sort   integer NOT NULL DEFAULT 0
);
INSERT INTO trade (code, label, sort) VALUES
  ('INST','Installation et protection de chantier',10),
  ('DEMO','Démolition et dépose',20),
  ('GO','Maçonnerie et gros œuvre',30),
  ('BA','Béton, coffrage, ferraillage, dallage',40),
  ('CLOI','Cloisons et doublages',50),
  ('ETAN','Étanchéité et isolation',60),
  ('CARR','Carrelage et faïence',70),
  ('PEIN','Peinture et préparation des supports',80),
  ('PLOM','Plomberie et sanitaires',90),
  ('ELEC','Électricité',100),
  ('MENU','Menuiseries',110),
  ('SOLS','Revêtements de sol',120),
  ('NETT','Nettoyage et évacuation',130),
  ('ETUD','Études, essais, DOE et réception',140);
