-- =====================================================================
-- NIVARD BTP Gestion — Migration 004 : chantiers, budgets, heures (Lot 4)
-- =====================================================================

INSERT INTO document_sequence_config (doc_type, prefix, label) VALUES ('chantier', 'CH', 'Chantier') ON CONFLICT DO NOTHING;
ALTER TABLE company_settings ADD COLUMN overtime_multiplier numeric(4,2) NOT NULL DEFAULT 1.25 CHECK (overtime_multiplier >= 1);

-- Salariés (ne sont pas forcément utilisateurs du logiciel)
CREATE TABLE employee (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name    text NOT NULL CHECK (length(trim(full_name)) > 0),
  job_title    text NOT NULL DEFAULT '',
  hourly_cost  numeric(10,2) NOT NULL CHECK (hourly_cost >= 0),   -- coût horaire chargé
  user_id      uuid UNIQUE REFERENCES app_user(id) ON DELETE SET NULL,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE site (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  name             text NOT NULL CHECK (length(trim(name)) > 0),
  client_id        uuid NOT NULL REFERENCES client(id),
  quote_id         uuid UNIQUE REFERENCES quote(id),
  site_type        text NOT NULL DEFAULT '',                -- logement, ERP, école…
  trade_code       text REFERENCES trade(code),
  address_line1    text NOT NULL DEFAULT '',
  address_line2    text NOT NULL DEFAULT '',
  postal_code      text NOT NULL DEFAULT '',
  city             text NOT NULL DEFAULT '',
  access_notes     text NOT NULL DEFAULT '',
  project_owner    text NOT NULL DEFAULT '',                -- maître d'ouvrage
  project_manager  text NOT NULL DEFAULT '',                -- maître d'œuvre
  manager_id       uuid REFERENCES app_user(id) ON DELETE SET NULL,   -- conducteur de travaux
  status           text NOT NULL DEFAULT 'preparation' CHECK (status IN ('preparation','en_cours','suspendu','termine')),
  planned_start    date,
  planned_end      date,
  actual_start     date,
  actual_end       date,
  progress_pct     numeric(5,2) NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),  -- avancement physique
  reception_date   date,
  notes            text NOT NULL DEFAULT '',
  created_by       uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end >= planned_start)
);
CREATE INDEX site_status_idx ON site(status);
CREATE INDEX site_client_idx ON site(client_id);

-- Budget : issu du devis accepté, des avenants et d'ajustements manuels
CREATE TABLE site_budget (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id           uuid NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  source            text NOT NULL CHECK (source IN ('devis','avenant','ajustement')),
  quote_version_id  uuid REFERENCES quote_version(id),
  category          text NOT NULL CHECK (category IN ('materiau','main_oeuvre','materiel','transport','evacuation','sous_traitance','frais','vente')),
  amount            numeric(14,2) NOT NULL,                 -- coût (ou CA HT pour « vente »)
  hours             numeric(12,2) NOT NULL DEFAULT 0,       -- heures prévues (main-d'œuvre)
  label             text NOT NULL DEFAULT '',
  created_by        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_budget_site_idx ON site_budget(site_id);

CREATE TABLE site_task (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id        uuid NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  title          text NOT NULL CHECK (length(trim(title)) > 0),
  start_date     date,
  end_date       date,
  planned_hours  numeric(10,2) NOT NULL DEFAULT 0,
  progress_pct   numeric(5,2) NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  is_milestone   boolean NOT NULL DEFAULT false,
  assignee       text NOT NULL DEFAULT '',
  sort           integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX site_task_site_idx ON site_task(site_id, sort);

-- Heures : déclarées → validées (ou refusées). Seules les heures validées comptent dans le coût réel.
CREATE TABLE timesheet (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id         uuid NOT NULL REFERENCES site(id),
  employee_id     uuid NOT NULL REFERENCES employee(id),
  task_id         uuid REFERENCES site_task(id) ON DELETE SET NULL,
  work_date       date NOT NULL,
  hours_normal    numeric(5,2) NOT NULL DEFAULT 0 CHECK (hours_normal >= 0 AND hours_normal <= 24),
  hours_overtime  numeric(5,2) NOT NULL DEFAULT 0 CHECK (hours_overtime >= 0 AND hours_overtime <= 24),
  hours_travel    numeric(5,2) NOT NULL DEFAULT 0 CHECK (hours_travel >= 0 AND hours_travel <= 24),
  task_label      text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'declare' CHECK (status IN ('declare','valide','refuse')),
  hourly_cost     numeric(10,2) NOT NULL,          -- figé à la saisie
  overtime_mult   numeric(4,2) NOT NULL,
  cost            numeric(12,2) NOT NULL,          -- coût calculé figé
  comment         text NOT NULL DEFAULT '',
  created_by      uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  validated_by    uuid REFERENCES app_user(id) ON DELETE SET NULL,
  validated_at    timestamptz,
  CHECK (hours_normal + hours_overtime + hours_travel > 0),
  CHECK (hours_normal + hours_overtime + hours_travel <= 24)
);
CREATE INDEX timesheet_site_idx ON timesheet(site_id, work_date);
CREATE INDEX timesheet_employee_idx ON timesheet(employee_id, work_date);

-- Dépenses saisies directement (hors factures fournisseurs du lot 5)
CREATE TABLE site_expense (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES site(id),
  category    text NOT NULL CHECK (category IN ('materiau','materiel','transport','evacuation','sous_traitance','frais')),
  label       text NOT NULL CHECK (length(trim(label)) > 0),
  supplier_id uuid REFERENCES supplier(id) ON DELETE SET NULL,
  amount_ht   numeric(14,2) NOT NULL CHECK (amount_ht <> 0),
  spent_on    date NOT NULL DEFAULT current_date,
  file_id     uuid REFERENCES stored_file(id),
  created_by  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_expense_site_idx ON site_expense(site_id);

-- Journal de chantier : comptes rendus, incidents, réserves, photos, documents
CREATE TABLE site_entry (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('compte_rendu','incident','reserve','photo','document')),
  title        text NOT NULL DEFAULT '',
  body         text NOT NULL DEFAULT '',
  entry_date   date NOT NULL DEFAULT current_date,
  phase        text CHECK (phase IN ('avant','pendant','apres')),          -- photos
  doc_category text NOT NULL DEFAULT '',                                     -- plan, CCTP, fiche technique, PV, DOE…
  include_doe  boolean NOT NULL DEFAULT false,
  location     text NOT NULL DEFAULT '',                                     -- réserves : localisation
  status       text CHECK (status IN ('ouverte','levee')),                   -- réserves
  lifted_at    date,
  file_id      uuid REFERENCES stored_file(id),
  created_by   uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'reserve' OR status IS NOT NULL)
);
CREATE INDEX site_entry_site_idx ON site_entry(site_id, kind, entry_date DESC);
