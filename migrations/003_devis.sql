-- =====================================================================
-- NIVARD BTP Gestion — Migration 003 : devis, versions, avenants (Lot 3)
-- Une version envoyée ou acceptée est figée : la base refuse toute
-- modification de ses lignes et de ses montants.
-- =====================================================================

CREATE TABLE quote (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          text NOT NULL UNIQUE,
  client_id       uuid NOT NULL REFERENCES client(id),
  title           text NOT NULL CHECK (length(trim(title)) > 0),
  template        text NOT NULL DEFAULT 'professionnel' CHECK (template IN ('particulier','professionnel','marche_public')),
  trade_code      text REFERENCES trade(code),          -- type de travaux principal (filtres)
  -- Adresse d'exécution (copiée : le devis reste juste même si la fiche client change)
  site_label      text NOT NULL DEFAULT '',
  site_line1      text NOT NULL DEFAULT '',
  site_line2      text NOT NULL DEFAULT '',
  site_postal     text NOT NULL DEFAULT '',
  site_city       text NOT NULL DEFAULT '',
  contact_name    text NOT NULL DEFAULT '',
  is_archived     boolean NOT NULL DEFAULT false,
  created_by      uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX quote_client_idx ON quote(client_id);

CREATE TABLE quote_version (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id          uuid NOT NULL REFERENCES quote(id) ON DELETE CASCADE,
  version           integer NOT NULL CHECK (version >= 1),
  kind              text NOT NULL DEFAULT 'devis' CHECK (kind IN ('devis','avenant')),
  amendment_number  text UNIQUE,                         -- AVT2026-0001 pour les avenants
  status            text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','envoye','accepte','refuse','remplace','annule')),
  doc_date          date NOT NULL DEFAULT current_date,
  validity_days     integer NOT NULL DEFAULT 30 CHECK (validity_days BETWEEN 1 AND 365),
  intro_text        text NOT NULL DEFAULT '',
  payment_terms     text NOT NULL DEFAULT '',
  conditions        text NOT NULL DEFAULT '',            -- conditions particulières
  exclusions        text NOT NULL DEFAULT '',
  observations      text NOT NULL DEFAULT '',
  discount_pct      numeric(6,3) NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
  deposit_pct       numeric(6,3) NOT NULL DEFAULT 0 CHECK (deposit_pct >= 0 AND deposit_pct <= 100),
  delay_text        text NOT NULL DEFAULT '',            -- délai d'exécution
  -- Totaux mis en cache (recalculés à chaque enregistrement)
  total_ht          numeric(14,2) NOT NULL DEFAULT 0,
  total_vat         numeric(14,2) NOT NULL DEFAULT 0,
  total_ttc         numeric(14,2) NOT NULL DEFAULT 0,
  total_cost        numeric(14,2),
  options_ht        numeric(14,2) NOT NULL DEFAULT 0,
  vat_breakdown     jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Cycle de vie
  frozen_at         timestamptz,
  sent_at           timestamptz,
  accepted_at       timestamptz,
  accepted_by_name  text,
  accepted_note     text,
  signature_file_id uuid REFERENCES stored_file(id),
  refused_at        timestamptz,
  refused_reason    text,
  pdf_file_id       uuid REFERENCES stored_file(id),    -- PDF archivé à l'envoi (preuve)
  created_by        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (quote_id, version)
);

CREATE TABLE quote_line (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id     uuid NOT NULL REFERENCES quote_version(id) ON DELETE CASCADE,
  sort           integer NOT NULL,
  line_type      text NOT NULL CHECK (line_type IN ('section','item','text')),
  level          smallint NOT NULL DEFAULT 1 CHECK (level IN (1,2)),
  code           text NOT NULL DEFAULT '',
  designation    text NOT NULL DEFAULT '',
  description    text NOT NULL DEFAULT '',
  unit_code      text REFERENCES unit(code),
  quantity       numeric(14,4),
  unit_price     numeric(14,4),
  discount_pct   numeric(6,3) NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
  vat_rate       numeric(5,2),
  is_option      boolean NOT NULL DEFAULT false,
  -- Données de chiffrage figées au moment du devis (jamais imprimées)
  price_item_id  uuid REFERENCES price_item(id) ON DELETE SET NULL,
  unit_cost      numeric(14,4),
  cost_by_kind   jsonb,                -- déboursé unitaire par type (matériaux, MO…)
  hours_per_unit numeric(10,4),        -- heures de main-d'œuvre par unité
  amount_ht      numeric(14,2),
  CHECK (line_type <> 'item' OR quantity IS NOT NULL)
);
CREATE INDEX quote_line_version_idx ON quote_line(version_id, sort);

-- ---- Verrouillage des versions figées ----
CREATE FUNCTION quote_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v uuid := COALESCE(NEW.version_id, OLD.version_id);
BEGIN
  IF (SELECT frozen_at FROM quote_version WHERE id = v) IS NOT NULL THEN
    RAISE EXCEPTION 'Version de devis figée : modification interdite (créez une nouvelle version ou un avenant)';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER quote_line_frozen BEFORE INSERT OR UPDATE OR DELETE ON quote_line
  FOR EACH ROW EXECUTE FUNCTION quote_line_guard();

CREATE FUNCTION quote_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.frozen_at IS NOT NULL THEN RAISE EXCEPTION 'Version de devis figée : suppression interdite'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.frozen_at IS NOT NULL AND (
       NEW.total_ht IS DISTINCT FROM OLD.total_ht OR NEW.total_ttc IS DISTINCT FROM OLD.total_ttc
    OR NEW.total_vat IS DISTINCT FROM OLD.total_vat OR NEW.discount_pct IS DISTINCT FROM OLD.discount_pct
    OR NEW.deposit_pct IS DISTINCT FROM OLD.deposit_pct OR NEW.doc_date IS DISTINCT FROM OLD.doc_date
    OR NEW.validity_days IS DISTINCT FROM OLD.validity_days OR NEW.payment_terms IS DISTINCT FROM OLD.payment_terms
    OR NEW.conditions IS DISTINCT FROM OLD.conditions OR NEW.exclusions IS DISTINCT FROM OLD.exclusions
    OR NEW.intro_text IS DISTINCT FROM OLD.intro_text OR NEW.observations IS DISTINCT FROM OLD.observations
    OR NEW.frozen_at IS DISTINCT FROM OLD.frozen_at OR NEW.pdf_file_id IS DISTINCT FROM OLD.pdf_file_id) THEN
    RAISE EXCEPTION 'Version de devis figée : modification interdite (créez une nouvelle version ou un avenant)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quote_version_frozen BEFORE UPDATE OR DELETE ON quote_version
  FOR EACH ROW EXECUTE FUNCTION quote_version_guard();

-- ---- Journal de vie du devis (traçabilité lisible) ----
CREATE TABLE quote_event (
  id          bigserial PRIMARY KEY,
  quote_id    uuid NOT NULL REFERENCES quote(id) ON DELETE CASCADE,
  version_id  uuid REFERENCES quote_version(id) ON DELETE SET NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  user_id     uuid REFERENCES app_user(id) ON DELETE SET NULL,
  event       text NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX quote_event_quote_idx ON quote_event(quote_id, at DESC);

-- Modèles d'en-tête de devis (textes par défaut selon le type de client)
ALTER TABLE company_settings
  ADD COLUMN quote_intro_particulier text NOT NULL DEFAULT 'Suite à votre demande, nous avons le plaisir de vous adresser notre proposition pour les travaux décrits ci-dessous.',
  ADD COLUMN quote_intro_professionnel text NOT NULL DEFAULT 'Nous vous prions de trouver ci-dessous notre offre pour les travaux référencés.',
  ADD COLUMN quote_intro_marche_public text NOT NULL DEFAULT 'Offre établie conformément aux pièces du dossier de consultation.',
  ADD COLUMN default_deposit_pct numeric(6,3) NOT NULL DEFAULT 30 CHECK (default_deposit_pct BETWEEN 0 AND 100);

-- L'administratif envoie et enregistre l'acceptation des devis (réglable dans Utilisateurs & droits)
INSERT INTO role_permission(role, permission) VALUES ('administratif', 'quotes.validate') ON CONFLICT DO NOTHING;
