-- =====================================================================
-- NIVARD BTP Gestion — Migration 005 : achats, fournisseurs, facturation,
-- situations de travaux, règlements (Lot 5)
-- Une facture validée (numérotée) est inaltérable : correction par avoir.
-- =====================================================================

-- ---------- Fournisseurs (complément) ----------
ALTER TABLE supplier
  ADD COLUMN siret text NOT NULL DEFAULT '',
  ADD COLUMN contact_name text NOT NULL DEFAULT '',
  ADD COLUMN address_line1 text NOT NULL DEFAULT '',
  ADD COLUMN postal_code text NOT NULL DEFAULT '',
  ADD COLUMN city text NOT NULL DEFAULT '',
  ADD COLUMN website text NOT NULL DEFAULT '',
  ADD COLUMN payment_days integer NOT NULL DEFAULT 30 CHECK (payment_days BETWEEN 0 AND 120),
  ADD COLUMN trades text NOT NULL DEFAULT '',
  ADD COLUMN account_code text NOT NULL DEFAULT '';   -- compte auxiliaire comptable (401…)

ALTER TABLE client ADD COLUMN account_code text NOT NULL DEFAULT '';   -- compte auxiliaire (411…)

-- Acomptes, situations et factures partagent la série chronologique « facture » (F) ; les avoirs ont leur série (AV).

ALTER TABLE company_settings
  ADD COLUMN default_retention_pct numeric(5,2) NOT NULL DEFAULT 5 CHECK (default_retention_pct BETWEEN 0 AND 5),
  ADD COLUMN vat_on_debits boolean NOT NULL DEFAULT false,         -- option pour la TVA d'après les débits
  ADD COLUMN price_increase_alert_pct numeric(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN acc_customers text NOT NULL DEFAULT '411000',
  ADD COLUMN acc_suppliers text NOT NULL DEFAULT '401000',
  ADD COLUMN acc_sales text NOT NULL DEFAULT '704000',              -- travaux
  ADD COLUMN acc_vat_collected text NOT NULL DEFAULT '445710',
  ADD COLUMN acc_vat_deductible text NOT NULL DEFAULT '445660',
  ADD COLUMN acc_purchases text NOT NULL DEFAULT '601000',
  ADD COLUMN acc_subcontracting text NOT NULL DEFAULT '604000',
  ADD COLUMN acc_other_purchases text NOT NULL DEFAULT '606000',
  ADD COLUMN acc_bank text NOT NULL DEFAULT '512000',
  ADD COLUMN acc_retention text NOT NULL DEFAULT '411700';

-- ---------- Prix fournisseurs (historique daté ; sert aussi au comparateur) ----------
CREATE TABLE supplier_price (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id      uuid NOT NULL REFERENCES supplier(id) ON DELETE CASCADE,
  supplier_ref     text NOT NULL DEFAULT '',
  designation      text NOT NULL,
  brand            text NOT NULL DEFAULT '',
  manufacturer_ref text NOT NULL DEFAULT '',
  ean              text NOT NULL DEFAULT '',
  spec_key         text NOT NULL DEFAULT '',     -- clé d'équivalence technique (validée par l'utilisateur)
  characteristics  text NOT NULL DEFAULT '',     -- dimensions, performances, normes
  unit_code        text REFERENCES unit(code),   -- unité de comparaison
  pack_qty         numeric(14,4) NOT NULL DEFAULT 1 CHECK (pack_qty > 0),  -- quantité d'unités par conditionnement vendu
  pack_label       text NOT NULL DEFAULT '',     -- ex. « sac de 35 kg », « palette de 50 »
  unit_price       numeric(14,4) NOT NULL CHECK (unit_price >= 0),         -- prix HT du conditionnement
  vat_rate         numeric(5,2) NOT NULL DEFAULT 20,
  price_status     text NOT NULL DEFAULT 'non_verifie' CHECK (price_status IN ('catalogue','pro','negocie','estime','non_verifie')),
  source           text NOT NULL CHECK (source IN ('commande','facture','import','manuel','connecteur')),
  price_date       date NOT NULL DEFAULT current_date,
  checked_at       timestamptz NOT NULL DEFAULT now(),
  valid_until      date,
  delivery_fee     numeric(12,2),
  free_delivery_from numeric(12,2),
  lead_time_days   integer,
  availability     text NOT NULL DEFAULT '',
  agency           text NOT NULL DEFAULT '',
  url              text NOT NULL DEFAULT '',
  discount_pct     numeric(5,2) NOT NULL DEFAULT 0,  -- remise connue
  created_by       uuid REFERENCES app_user(id) ON DELETE SET NULL
);
CREATE INDEX supplier_price_ref_idx ON supplier_price(supplier_id, lower(supplier_ref), price_date DESC);
CREATE INDEX supplier_price_spec_idx ON supplier_price(spec_key) WHERE spec_key <> '';

-- ---------- Commandes fournisseurs ----------
CREATE TABLE purchase_order (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           text NOT NULL UNIQUE,
  supplier_id      uuid NOT NULL REFERENCES supplier(id),
  site_id          uuid REFERENCES site(id),
  category         text NOT NULL DEFAULT 'materiau' CHECK (category IN ('materiau','materiel','transport','evacuation','sous_traitance','frais')),
  status           text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','envoyee','partielle','livree','annulee')),
  order_date       date NOT NULL DEFAULT current_date,
  expected_date    date,
  delivery_address text NOT NULL DEFAULT '',
  notes            text NOT NULL DEFAULT '',
  total_ht         numeric(14,2) NOT NULL DEFAULT 0,
  total_vat        numeric(14,2) NOT NULL DEFAULT 0,
  total_ttc        numeric(14,2) NOT NULL DEFAULT 0,
  sent_at          timestamptz,
  sent_by          uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_by       uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX purchase_order_site_idx ON purchase_order(site_id);

CREATE TABLE purchase_order_line (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id             uuid NOT NULL REFERENCES purchase_order(id) ON DELETE CASCADE,
  sort              integer NOT NULL,
  designation       text NOT NULL CHECK (length(trim(designation)) > 0),
  supplier_ref      text NOT NULL DEFAULT '',
  unit_code         text REFERENCES unit(code),
  quantity          numeric(14,4) NOT NULL CHECK (quantity > 0),
  unit_price        numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  vat_rate          numeric(5,2) NOT NULL DEFAULT 20,
  amount_ht         numeric(14,2) NOT NULL,
  planned_unit_cost numeric(14,4),          -- prix prévu au chiffrage (comparaison prévu / acheté)
  price_item_id     uuid REFERENCES price_item(id) ON DELETE SET NULL
);
CREATE INDEX purchase_order_line_po_idx ON purchase_order_line(po_id, sort);

CREATE TABLE delivery_note (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id         uuid NOT NULL REFERENCES purchase_order(id),
  received_on   date NOT NULL DEFAULT current_date,
  supplier_ref  text NOT NULL DEFAULT '',    -- n° du bon de livraison fournisseur
  notes         text NOT NULL DEFAULT '',
  file_id       uuid REFERENCES stored_file(id),
  created_by    uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE delivery_line (
  delivery_id  uuid NOT NULL REFERENCES delivery_note(id) ON DELETE CASCADE,
  po_line_id   uuid NOT NULL REFERENCES purchase_order_line(id),
  quantity     numeric(14,4) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (delivery_id, po_line_id)
);

-- ---------- Demandes de prix et comparaison des devis fournisseurs ----------
CREATE TABLE price_request (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text NOT NULL CHECK (length(trim(title)) > 0),
  site_id     uuid REFERENCES site(id),
  needed_by   date,
  lines       jsonb NOT NULL DEFAULT '[]'::jsonb,     -- [{designation, unit_code, quantity}]
  status      text NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','attribuee','annulee')),
  awarded_reply_id uuid,
  created_by  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE price_request_reply (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    uuid NOT NULL REFERENCES price_request(id) ON DELETE CASCADE,
  supplier_id   uuid NOT NULL REFERENCES supplier(id),
  received_on   date NOT NULL DEFAULT current_date,
  line_prices   jsonb NOT NULL DEFAULT '[]'::jsonb,     -- [prix unitaire HT | null] dans l'ordre des lignes
  delivery_fee  numeric(12,2) NOT NULL DEFAULT 0,
  lead_time_days integer,
  valid_until   date,
  notes         text NOT NULL DEFAULT '',
  file_id       uuid REFERENCES stored_file(id),
  UNIQUE (request_id, supplier_id)
);

-- ---------- Factures d'achat ----------
CREATE TABLE supplier_invoice (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id       uuid NOT NULL REFERENCES supplier(id),
  supplier_ref      text NOT NULL CHECK (length(trim(supplier_ref)) > 0),   -- n° de facture du fournisseur
  site_id           uuid REFERENCES site(id),
  purchase_order_id uuid REFERENCES purchase_order(id),
  category          text NOT NULL DEFAULT 'materiau' CHECK (category IN ('materiau','materiel','transport','evacuation','sous_traitance','frais')),
  invoice_date      date NOT NULL,
  due_date          date NOT NULL,
  amount_ht         numeric(14,2) NOT NULL,
  amount_vat        numeric(14,2) NOT NULL,
  amount_ttc        numeric(14,2) NOT NULL,
  status            text NOT NULL DEFAULT 'a_payer' CHECK (status IN ('a_payer','payee','annulee')),
  paid_on           date,
  file_id           uuid REFERENCES stored_file(id),
  notes             text NOT NULL DEFAULT '',
  created_by        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (amount_ttc = amount_ht + amount_vat),
  CHECK (due_date >= invoice_date)
);
CREATE UNIQUE INDEX supplier_invoice_uq ON supplier_invoice(supplier_id, lower(supplier_ref));
CREATE INDEX supplier_invoice_site_idx ON supplier_invoice(site_id);

-- ---------- Factures clients (acompte, situation, facture, avoir) ----------
CREATE TABLE invoice (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number                 text UNIQUE,                       -- attribué à la validation
  type                   text NOT NULL CHECK (type IN ('acompte','situation','facture','avoir')),
  status                 text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','emise')),
  client_id              uuid NOT NULL REFERENCES client(id),
  site_id                uuid REFERENCES site(id),
  quote_id               uuid REFERENCES quote(id),
  credited_invoice_id    uuid REFERENCES invoice(id),        -- avoir → facture corrigée
  title                  text NOT NULL DEFAULT '',
  issue_date             date NOT NULL DEFAULT current_date,
  due_date               date NOT NULL DEFAULT current_date + 30,
  payment_terms          text NOT NULL DEFAULT '',
  notes                  text NOT NULL DEFAULT '',
  discount_pct           numeric(6,3) NOT NULL DEFAULT 0,
  retention_pct          numeric(5,2) NOT NULL DEFAULT 0 CHECK (retention_pct BETWEEN 0 AND 5),
  total_ht               numeric(14,2) NOT NULL DEFAULT 0,
  total_vat              numeric(14,2) NOT NULL DEFAULT 0,
  total_ttc              numeric(14,2) NOT NULL DEFAULT 0,
  vat_breakdown          jsonb NOT NULL DEFAULT '[]'::jsonb,
  retention_amount       numeric(14,2) NOT NULL DEFAULT 0,   -- retenue de garantie (sur TTC)
  net_to_pay             numeric(14,2) NOT NULL DEFAULT 0,
  retention_released_on  date,
  client_snapshot        jsonb,                              -- identité client figée à la validation
  company_snapshot       jsonb,                              -- mentions légales figées à la validation
  pdf_file_id            uuid REFERENCES stored_file(id),
  validated_at           timestamptz,
  validated_by           uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_by             uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'brouillon' OR number IS NOT NULL),
  CHECK (type <> 'avoir' OR credited_invoice_id IS NOT NULL)
);
CREATE INDEX invoice_client_idx ON invoice(client_id);
CREATE INDEX invoice_site_idx ON invoice(site_id);

CREATE TABLE invoice_line (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     uuid NOT NULL REFERENCES invoice(id) ON DELETE CASCADE,
  sort           integer NOT NULL,
  line_type      text NOT NULL CHECK (line_type IN ('section','item','text')),
  level          smallint NOT NULL DEFAULT 1,
  designation    text NOT NULL DEFAULT '',
  description    text NOT NULL DEFAULT '',
  unit_code      text REFERENCES unit(code),
  quantity       numeric(14,4),
  unit_price     numeric(14,4),
  discount_pct   numeric(6,3) NOT NULL DEFAULT 0,
  vat_rate       numeric(5,2),
  amount_ht      numeric(14,2),
  quote_line_id  uuid REFERENCES quote_line(id),
  is_deduction   boolean NOT NULL DEFAULT false          -- déduction d'acompte
);
CREATE INDEX invoice_line_invoice_idx ON invoice_line(invoice_id, sort);

CREATE FUNCTION invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'brouillon' THEN RAISE EXCEPTION 'Facture validée : suppression interdite (établissez un avoir)'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'brouillon' AND (
       NEW.number IS DISTINCT FROM OLD.number OR NEW.type IS DISTINCT FROM OLD.type OR NEW.client_id IS DISTINCT FROM OLD.client_id
    OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.total_ht IS DISTINCT FROM OLD.total_ht OR NEW.total_vat IS DISTINCT FROM OLD.total_vat OR NEW.total_ttc IS DISTINCT FROM OLD.total_ttc
    OR NEW.retention_amount IS DISTINCT FROM OLD.retention_amount OR NEW.net_to_pay IS DISTINCT FROM OLD.net_to_pay
    OR NEW.client_snapshot IS DISTINCT FROM OLD.client_snapshot OR NEW.company_snapshot IS DISTINCT FROM OLD.company_snapshot
    OR NEW.status IS DISTINCT FROM OLD.status OR NEW.pdf_file_id IS DISTINCT FROM OLD.pdf_file_id OR NEW.credited_invoice_id IS DISTINCT FROM OLD.credited_invoice_id) THEN
    RAISE EXCEPTION 'Facture validée : modification interdite (établissez un avoir)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_validated BEFORE UPDATE OR DELETE ON invoice FOR EACH ROW EXECUTE FUNCTION invoice_guard();

CREATE FUNCTION invoice_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM invoice WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id);
  IF s IS NOT NULL AND s <> 'brouillon' THEN RAISE EXCEPTION 'Facture validée : modification interdite (établissez un avoir)'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER invoice_line_validated BEFORE INSERT OR UPDATE OR DELETE ON invoice_line FOR EACH ROW EXECUTE FUNCTION invoice_line_guard();

-- ---------- Situations de travaux ----------
CREATE TABLE progress_statement (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES site(id),
  rank             integer NOT NULL,                        -- situation n° 1, 2, 3… du chantier
  number           text UNIQUE,                             -- S2026-0001 à la validation
  period_end       date NOT NULL DEFAULT current_date,
  status           text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','validee')),
  contract_ht      numeric(14,2) NOT NULL DEFAULT 0,
  cumulative_ht    numeric(14,2) NOT NULL DEFAULT 0,
  previous_ht      numeric(14,2) NOT NULL DEFAULT 0,
  period_ht        numeric(14,2) NOT NULL DEFAULT 0,
  retention_pct    numeric(5,2) NOT NULL DEFAULT 5,
  invoice_id       uuid REFERENCES invoice(id),
  created_by       uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, rank)
);
CREATE TABLE progress_line (
  statement_id        uuid NOT NULL REFERENCES progress_statement(id) ON DELETE CASCADE,
  quote_line_id       uuid NOT NULL REFERENCES quote_line(id),
  sort                integer NOT NULL,
  designation         text NOT NULL,
  unit_code           text,
  quantity            numeric(14,4),
  contract_ht         numeric(14,2) NOT NULL,
  vat_rate            numeric(5,2) NOT NULL,
  cumulative_pct      numeric(7,4) NOT NULL DEFAULT 0 CHECK (cumulative_pct BETWEEN 0 AND 100),
  cumulative_ht       numeric(14,2) NOT NULL DEFAULT 0,
  previous_ht         numeric(14,2) NOT NULL DEFAULT 0,
  period_ht           numeric(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (statement_id, quote_line_id)
);
CREATE FUNCTION progress_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  IF TG_TABLE_NAME = 'progress_statement' THEN
    IF TG_OP = 'DELETE' AND OLD.status = 'validee' THEN RAISE EXCEPTION 'Situation validée : suppression interdite'; END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'validee' AND (NEW.cumulative_ht IS DISTINCT FROM OLD.cumulative_ht OR NEW.period_ht IS DISTINCT FROM OLD.period_ht
       OR NEW.status IS DISTINCT FROM OLD.status OR NEW.number IS DISTINCT FROM OLD.number OR NEW.retention_pct IS DISTINCT FROM OLD.retention_pct) THEN
      RAISE EXCEPTION 'Situation validée : modification interdite';
    END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;
  SELECT status INTO s FROM progress_statement WHERE id = COALESCE(NEW.statement_id, OLD.statement_id);
  IF s = 'validee' THEN RAISE EXCEPTION 'Situation validée : modification interdite'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER progress_statement_guard BEFORE UPDATE OR DELETE ON progress_statement FOR EACH ROW EXECUTE FUNCTION progress_guard();
CREATE TRIGGER progress_line_guard BEFORE INSERT OR UPDATE OR DELETE ON progress_line FOR EACH ROW EXECUTE FUNCTION progress_guard();

-- ---------- Règlements et relances ----------
CREATE TABLE payment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES invoice(id),
  paid_on     date NOT NULL,
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  method      text NOT NULL CHECK (method IN ('virement','cheque','especes','carte','prelevement','compensation','retenue_garantie')),
  reference   text NOT NULL DEFAULT '',
  created_by  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_invoice_idx ON payment(invoice_id);
-- Le journal des règlements est conservé : pas de modification, suppression tracée par contre-passation
CREATE TRIGGER payment_no_update BEFORE UPDATE ON payment FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();

CREATE TABLE invoice_reminder (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES invoice(id),
  sent_on     date NOT NULL DEFAULT current_date,
  level       smallint NOT NULL CHECK (level BETWEEN 1 AND 3),   -- 1 relance amiable, 2 relance ferme, 3 mise en demeure
  channel     text NOT NULL DEFAULT 'email',
  note        text NOT NULL DEFAULT '',
  created_by  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Vue : solde de chaque facture émise
CREATE VIEW invoice_balance AS
SELECT i.id,
       i.net_to_pay,
       COALESCE((SELECT sum(amount) FROM payment p WHERE p.invoice_id=i.id AND p.method <> 'retenue_garantie'), 0) AS paid,
       COALESCE((SELECT sum(a.total_ttc) FROM invoice a WHERE a.credited_invoice_id=i.id AND a.type='avoir' AND a.status='emise'), 0) AS credited,
       COALESCE((SELECT sum(amount) FROM payment p WHERE p.invoice_id=i.id AND p.method = 'retenue_garantie'), 0) AS retention_paid,
       i.net_to_pay
         - COALESCE((SELECT sum(amount) FROM payment p WHERE p.invoice_id=i.id AND p.method <> 'retenue_garantie'), 0)
         - COALESCE((SELECT sum(a.total_ttc) FROM invoice a WHERE a.credited_invoice_id=i.id AND a.type='avoir' AND a.status='emise'), 0) AS balance
  FROM invoice i WHERE i.type <> 'avoir';
