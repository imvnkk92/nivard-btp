-- =====================================================================
-- NIVARD BTP Gestion — Migration 002 : clients (CRM), fournisseurs,
-- bibliothèque de prix et historique (Lot 2)
-- =====================================================================

-- ---------- Clients et prospects ----------
CREATE TABLE client (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('particulier','entreprise','syndic','architecte','moe','bailleur','collectivite','autre')),
  status          text NOT NULL DEFAULT 'client' CHECK (status IN ('prospect','client')),
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  siret           text NOT NULL DEFAULT '',
  vat_number      text NOT NULL DEFAULT '',
  email           text NOT NULL DEFAULT '',
  phone           text NOT NULL DEFAULT '',
  address_line1   text NOT NULL DEFAULT '',     -- adresse de facturation
  address_line2   text NOT NULL DEFAULT '',
  postal_code     text NOT NULL DEFAULT '',
  city            text NOT NULL DEFAULT '',
  country         text NOT NULL DEFAULT 'France',
  payment_terms   text NOT NULL DEFAULT '',     -- vide = conditions par défaut de l'entreprise
  notes           text NOT NULL DEFAULT '',
  is_archived     boolean NOT NULL DEFAULT false,
  created_by      uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_name_idx ON client (lower(name));
CREATE INDEX client_kind_idx ON client (kind) WHERE NOT is_archived;

CREATE TABLE client_contact (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid NOT NULL REFERENCES client(id) ON DELETE CASCADE,
  full_name   text NOT NULL CHECK (length(trim(full_name)) > 0),
  job_title   text NOT NULL DEFAULT '',
  email       text NOT NULL DEFAULT '',
  phone       text NOT NULL DEFAULT '',
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_contact_client_idx ON client_contact(client_id);

-- Adresses de chantier (réutilisables d'un devis à l'autre)
CREATE TABLE client_site_address (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id     uuid NOT NULL REFERENCES client(id) ON DELETE CASCADE,
  label         text NOT NULL DEFAULT '',
  address_line1 text NOT NULL CHECK (length(trim(address_line1)) > 0),
  address_line2 text NOT NULL DEFAULT '',
  postal_code   text NOT NULL DEFAULT '',
  city          text NOT NULL DEFAULT '',
  access_notes  text NOT NULL DEFAULT '',      -- digicode, gardien, contraintes d'accès…
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_site_address_client_idx ON client_site_address(client_id);

-- Notes, appels, comptes rendus et relances programmées
CREATE TABLE client_activity (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL REFERENCES client(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('note','appel','compte_rendu','relance')),
  body         text NOT NULL CHECK (length(trim(body)) > 0),
  due_date     date,                            -- relances : date prévue
  done_at      timestamptz,                     -- relances : faite le
  assigned_to  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_by   uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'relance' OR due_date IS NOT NULL)
);
CREATE INDEX client_activity_client_idx ON client_activity(client_id, created_at DESC);
CREATE INDEX client_activity_todo_idx ON client_activity(due_date) WHERE kind = 'relance' AND done_at IS NULL;

CREATE TABLE client_attachment (
  client_id  uuid NOT NULL REFERENCES client(id) ON DELETE CASCADE,
  file_id    uuid NOT NULL REFERENCES stored_file(id) ON DELETE CASCADE,
  label      text NOT NULL DEFAULT '',
  PRIMARY KEY (client_id, file_id)
);

-- ---------- Fournisseurs (complété au lot 5) ----------
CREATE TABLE supplier (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  email       text NOT NULL DEFAULT '',
  phone       text NOT NULL DEFAULT '',
  notes       text NOT NULL DEFAULT '',
  is_archived boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supplier_name_uq ON supplier (lower(name));

-- ---------- Bibliothèque de prix ----------
-- Un « ouvrage » = une ligne réutilisable dans un devis, décomposée en composants.
CREATE TABLE price_item (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL,
  trade_code        text NOT NULL REFERENCES trade(code),
  family            text NOT NULL DEFAULT '',
  designation       text NOT NULL CHECK (length(trim(designation)) > 0),
  description       text NOT NULL DEFAULT '',   -- descriptif technique détaillé
  observations      text NOT NULL DEFAULT '',   -- conditions d'application
  unit_code         text NOT NULL REFERENCES unit(code),
  -- Paramètres de prix (NULL = valeur par défaut de l'entreprise)
  pricing_method    text NOT NULL DEFAULT 'marge' CHECK (pricing_method IN ('marge','coefficient','prix_cible')),
  site_costs_pct    numeric(6,3),
  overhead_pct      numeric(6,3),
  margin_pct        numeric(6,3),
  coefficient       numeric(8,4),
  target_price      numeric(14,2),
  public_price_ht   numeric(14,2),              -- tarif « marché public » (NULL = tarif standard)
  -- Traçabilité de la donnée
  source            text NOT NULL DEFAULT '',
  reliability       text NOT NULL DEFAULT 'a_valider' CHECK (reliability IN ('verifie','estimation','a_valider')),
  price_date        date,
  zone              text NOT NULL DEFAULT '',
  is_archived       boolean NOT NULL DEFAULT false,
  -- Résultats du moteur, recalculés à chaque enregistrement ou changement des paramètres par défaut
  calc_debourse_sec numeric(14,2) NOT NULL DEFAULT 0,
  calc_prix_revient numeric(14,2) NOT NULL DEFAULT 0,
  calc_prix_vente   numeric(14,2) NOT NULL DEFAULT 0,
  calc_taux_marque  numeric(7,2),
  calc_alerts       text[] NOT NULL DEFAULT '{}',
  created_by        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX price_item_code_uq ON price_item (upper(code));
CREATE INDEX price_item_trade_idx ON price_item (trade_code) WHERE NOT is_archived;
CREATE INDEX price_item_designation_idx ON price_item (lower(designation));

CREATE TABLE price_component (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id        uuid NOT NULL REFERENCES price_item(id) ON DELETE CASCADE,
  sort           integer NOT NULL DEFAULT 0,
  kind           text NOT NULL CHECK (kind IN ('materiau','main_oeuvre','materiel','transport','evacuation','sous_traitance')),
  designation    text NOT NULL DEFAULT '',
  unit_code      text REFERENCES unit(code),
  quantity       numeric(14,4) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  waste_pct      numeric(6,3) NOT NULL DEFAULT 0 CHECK (waste_pct >= 0 AND waste_pct < 100),
  unit_cost      numeric(14,4) CHECK (unit_cost >= 0),   -- NULL = non renseigné (MO : taux par défaut)
  supplier_id    uuid REFERENCES supplier(id) ON DELETE SET NULL,
  supplier_ref   text NOT NULL DEFAULT ''
);
CREATE INDEX price_component_item_idx ON price_component(item_id, sort);

-- Historique daté de chaque changement de prix (jamais modifié)
CREATE TABLE price_history (
  id           bigserial PRIMARY KEY,
  item_id      uuid NOT NULL REFERENCES price_item(id) ON DELETE CASCADE,
  at           timestamptz NOT NULL DEFAULT now(),
  user_id      uuid REFERENCES app_user(id) ON DELETE SET NULL,
  reason       text NOT NULL,                  -- creation, modification, import, masse, parametres
  debourse_sec numeric(14,2) NOT NULL,
  prix_revient numeric(14,2) NOT NULL,
  prix_vente   numeric(14,2) NOT NULL,
  snapshot     jsonb NOT NULL                  -- composants et paramètres au moment du changement
);
CREATE INDEX price_history_item_idx ON price_history(item_id, at DESC);
CREATE TRIGGER price_history_no_update BEFORE UPDATE OR DELETE ON price_history
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION audit_log_immutable();

-- L'administratif prépare les devis : il gère aussi la bibliothèque de prix (droit ajouté au lot 2)
INSERT INTO role_permission(role, permission) VALUES ('administratif', 'prices.write') ON CONFLICT DO NOTHING;
