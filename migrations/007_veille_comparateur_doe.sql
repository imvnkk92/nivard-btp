-- =====================================================================
-- NIVARD BTP Gestion — Migration 007 : veille appels d'offres, profil
-- entreprise et références, connecteurs, comparateur fournisseurs (Lot 7)
-- =====================================================================

-- ---------- Profil de l'entreprise (seules ces données alimentent les mémoires techniques) ----------
CREATE TABLE company_profile (
  id                   smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  presentation         text NOT NULL DEFAULT '',
  workforce            text NOT NULL DEFAULT '',    -- effectifs (déclarés par l'entreprise)
  human_means          text NOT NULL DEFAULT '',
  equipment            text NOT NULL DEFAULT '',
  qualifications       text NOT NULL DEFAULT '',    -- uniquement celles détenues
  certifications       text NOT NULL DEFAULT '',
  methodology          text NOT NULL DEFAULT '',
  site_organisation    text NOT NULL DEFAULT '',
  safety               text NOT NULL DEFAULT '',
  cleanliness_waste    text NOT NULL DEFAULT '',
  self_checks          text NOT NULL DEFAULT '',
  interfaces           text NOT NULL DEFAULT '',
  doe_reception        text NOT NULL DEFAULT '',
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid REFERENCES app_user(id) ON DELETE SET NULL
);
INSERT INTO company_profile (id) VALUES (1);

CREATE TABLE company_reference (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL CHECK (length(trim(title)) > 0),
  client       text NOT NULL DEFAULT '',
  location     text NOT NULL DEFAULT '',
  year         integer CHECK (year BETWEEN 1990 AND 2100),
  amount_ht    numeric(14,2),
  trades       text[] NOT NULL DEFAULT '{}',          -- codes corps d'état
  description  text NOT NULL DEFAULT '',
  site_id      uuid REFERENCES site(id) ON DELETE SET NULL,
  validated    boolean NOT NULL DEFAULT false,         -- seules les références validées sont utilisées
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------- Connecteurs (sources d'annonces et fournisseurs) ----------
CREATE TABLE connector (
  code          text PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('ao','fournisseur')),
  label         text NOT NULL,
  access_mode   text NOT NULL,                          -- api_publique, import_fichier, lien, non_disponible
  status        text NOT NULL CHECK (status IN ('connecte','authentification_requise','import_disponible','acces_non_disponible','erreur_temporaire','prix_non_verifie','non_teste')),
  enabled       boolean NOT NULL DEFAULT false,
  config        jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_enc    text,                                   -- identifiants chiffrés (AES-256-GCM)
  last_run_at   timestamptz,
  last_error    text,
  last_result   jsonb,
  notes         text NOT NULL DEFAULT ''
);
INSERT INTO connector (code, kind, label, access_mode, status, enabled, config, notes) VALUES
 ('boamp', 'ao', 'BOAMP (open data DILA)', 'api_publique', 'non_teste', true,
  '{"base_url":"https://boamp-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/boamp/records","page_size":100,"days_back":15}',
  'API publique Opendatasoft, Licence Ouverte. Noms de champs à confirmer lors de la première connexion réelle.'),
 ('decp', 'ao', 'Données essentielles de la commande publique (DECP)', 'non_disponible', 'acces_non_disponible', false, '{}',
  'Données des marchés ATTRIBUÉS (pas des consultations en cours) : utiles pour la veille concurrentielle. Connecteur non développé.'),
 ('place', 'ao', 'PLACE – marches-publics.gouv.fr', 'lien', 'acces_non_disponible', false, '{"url":"https://www.marches-publics.gouv.fr/"}',
  'Pas d''API publique de recherche connue : utiliser les alertes e-mail de la plateforme et saisir/importer les consultations.'),
 ('maximilien', 'ao', 'Maximilien (Île-de-France)', 'lien', 'acces_non_disponible', false, '{"url":"https://marches.maximilien.fr/"}',
  'Profil d''acheteurs francilien : alertes e-mail de la plateforme ; pas d''intégration automatique.'),
 ('cedeo', 'fournisseur', 'CEDEO', 'import_fichier', 'import_disponible', true, '{}', 'Aucune API publique connue : import du fichier tarif fourni par l''agence ou export de l''espace pro, saisie manuelle, lien produit.'),
 ('pdb', 'fournisseur', 'La Plateforme du Bâtiment', 'import_fichier', 'import_disponible', true, '{}', 'Aucune API publique connue : import de fichier, saisie manuelle, lien produit.'),
 ('sfic', 'fournisseur', 'SFIC', 'import_fichier', 'import_disponible', true, '{}', 'Aucune API publique connue : import de fichier, saisie manuelle, lien produit.'),
 ('pointp', 'fournisseur', 'Point.P', 'import_fichier', 'import_disponible', true, '{}', 'Aucune API publique connue : import de fichier, saisie manuelle, lien produit.'),
 ('negoce_local', 'fournisseur', 'Négoces locaux / autres', 'import_fichier', 'import_disponible', true, '{}', 'Import de fichier tarif ou saisie manuelle.');

-- ---------- Profils de veille ----------
CREATE TABLE tender_watch (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  keywords      text[] NOT NULL DEFAULT '{}',
  exclude_words text[] NOT NULL DEFAULT '{}',
  departments   text[] NOT NULL DEFAULT '{}',
  cpv           text[] NOT NULL DEFAULT '{}',
  min_amount    numeric(14,2),
  max_amount    numeric(14,2),
  market_scope  text NOT NULL DEFAULT 'public' CHECK (market_scope IN ('public','prive','tous')),
  buyer_types   text[] NOT NULL DEFAULT '{}',
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO tender_watch (name, keywords, departments, cpv, min_amount, max_amount) VALUES (
  'Île-de-France – corps d''état NIVARD',
  ARRAY['peinture','maçonnerie','gros oeuvre','gros œuvre','rénovation','réhabilitation','carrelage','faïence','plomberie','sanitaire','électricité','menuiserie','plâtrerie','cloison','revêtement de sol','remise en état','étanchéité'],
  ARRAY['75','77','78','91','92','93','94','95'],
  ARRAY['45442100','45431000','45330000','45310000','45421000','45410000','45262500','45453000','45454000','45432100','45261420'],
  10000, 1500000);

-- ---------- Annonces collectées (dédupliquées, historisées) ----------
CREATE TABLE tender_notice (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source           text NOT NULL REFERENCES connector(code),
  source_id        text NOT NULL,
  group_id         uuid,                                 -- annonces identiques / republications regroupées
  title            text NOT NULL,
  buyer            text NOT NULL DEFAULT '',
  buyer_type       text NOT NULL DEFAULT '',
  publication_date date,
  deadline         timestamptz,
  departments      text[] NOT NULL DEFAULT '{}',
  cpv              text[] NOT NULL DEFAULT '{}',
  descriptors      text[] NOT NULL DEFAULT '{}',
  amount           numeric(14,2),
  procedure        text NOT NULL DEFAULT '',
  notice_kind      text NOT NULL DEFAULT '',             -- avis initial, rectificatif, résultat…
  url              text NOT NULL DEFAULT '',
  raw              jsonb NOT NULL DEFAULT '{}'::jsonb,
  score            integer,
  score_details    jsonb NOT NULL DEFAULT '[]'::jsonb,
  status           text NOT NULL DEFAULT 'nouveau' CHECK (status IN ('nouveau','vu','ignore','converti')),
  tender_id        uuid REFERENCES tender(id) ON DELETE SET NULL,
  first_seen       timestamptz NOT NULL DEFAULT now(),
  last_seen        timestamptz NOT NULL DEFAULT now(),
  versions         jsonb NOT NULL DEFAULT '[]'::jsonb,   -- historique des modifications de l'annonce
  UNIQUE (source, source_id)
);
CREATE INDEX tender_notice_group_idx ON tender_notice(group_id);
CREATE INDEX tender_notice_deadline_idx ON tender_notice(deadline);

ALTER TABLE tender ADD COLUMN notice_id uuid REFERENCES tender_notice(id) ON DELETE SET NULL;

-- ---------- Comparateur : validité des prix ----------
ALTER TABLE company_settings ADD COLUMN price_validity_days integer NOT NULL DEFAULT 90 CHECK (price_validity_days BETWEEN 1 AND 730);
