-- GoPay Liberia (Loop Masters), Track 1: G2P disbursement + P2G collection with revenue split
-- Amounts are NUMERIC(18,2). Audit, split records and split rules are insert-only (triggers below).

CREATE TABLE IF NOT EXISTS agency (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  code            TEXT NOT NULL UNIQUE,
  contact_person  TEXT NOT NULL,
  contact_email   TEXT,
  currencies      TEXT[] NOT NULL,              -- {USD}, {LRD} or {USD,LRD}
  payer_dfsp_id   TEXT NOT NULL,                -- payer DFSP the agency pays from (G2P)
  funding_account TEXT NOT NULL,                -- funding / collection account identifier
  collection_dfsp_id TEXT,                      -- payee DFSP holding the collection account (P2G)
  status          TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_user (
  id            SERIAL PRIMARY KEY,
  agency_id     INT REFERENCES agency(id),      -- NULL for portal administrators
  username      TEXT NOT NULL UNIQUE,
  full_name     TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('ADMIN','MAKER','CHECKER','REVENUE_ADMIN')),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by    TEXT NOT NULL
);

-- ---------- UC-1 G2P ----------
CREATE TABLE IF NOT EXISTS batch (
  id              SERIAL PRIMARY KEY,
  agency_id       INT NOT NULL REFERENCES agency(id),
  parent_batch_id INT REFERENCES batch(id),
  programme       TEXT NOT NULL,
  period          TEXT NOT NULL,
  control_count   INT NOT NULL,
  control_totals  JSONB NOT NULL,               -- {"USD":"1234.50"}
  file_name       TEXT,
  status          TEXT NOT NULL,
  status_message  TEXT,
  validation_summary JSONB,
  submitted_by    TEXT,
  submitted_at    TIMESTAMPTZ,
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  reject_reason   TEXT,
  scheduled_at    TIMESTAMPTZ,
  execution_started_at  TIMESTAMPTZ,
  execution_finished_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS batch_record (
  id               SERIAL PRIMARY KEY,
  batch_id         INT NOT NULL REFERENCES batch(id),
  row_no           INT NOT NULL,
  beneficiary_name TEXT,
  beneficiary_id   TEXT,
  id_type          TEXT,
  id_value         TEXT,
  payee_dfsp_id    TEXT,
  amount           NUMERIC(18,2),
  currency         TEXT,
  description      TEXT,
  raw              JSONB NOT NULL,
  status           TEXT NOT NULL,             -- VALIDATED | REJECTED_AT_VALIDATION | EXCLUDED | IN_PROGRESS | COMPLETED | FAILED
  validation_errors JSONB,
  transfer_id      UUID,
  resolved_dfsp_id TEXT,
  resolved_name    TEXT,
  error_code       TEXT,
  error_reason     TEXT,
  settlement_window_id TEXT,
  completed_at     TIMESTAMPTZ,
  source_record_id INT REFERENCES batch_record(id), -- original failed record when resubmitted
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS batch_record_batch_idx ON batch_record(batch_id);
CREATE UNIQUE INDEX IF NOT EXISTS batch_record_transfer_idx ON batch_record(transfer_id) WHERE transfer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification (
  id          SERIAL PRIMARY KEY,
  transfer_id UUID NOT NULL,
  dfsp_id     TEXT NOT NULL,
  recipient   TEXT NOT NULL,
  message     TEXT NOT NULL,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- UC-2 P2G ----------
CREATE TABLE IF NOT EXISTS agency_alias (
  alias        TEXT PRIMARY KEY,              -- e.g. LRA-DOM
  agency_id    INT NOT NULL REFERENCES agency(id),
  payment_type TEXT NOT NULL CHECK (payment_type IN ('DOMESTIC','CUSTOMS')),
  UNIQUE (agency_id, payment_type)
);

CREATE TABLE IF NOT EXISTS service (
  id           SERIAL PRIMARY KEY,
  agency_id    INT NOT NULL REFERENCES agency(id),
  code         TEXT NOT NULL,
  name         TEXT NOT NULL,
  payment_type TEXT NOT NULL CHECK (payment_type IN ('DOMESTIC','CUSTOMS')),
  currency     TEXT NOT NULL,
  fee_mode     TEXT NOT NULL CHECK (fee_mode IN ('FIXED','VARIABLE')),
  fixed_amount NUMERIC(18,2),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   TEXT NOT NULL,
  UNIQUE (agency_id, code)
);

CREATE TABLE IF NOT EXISTS split_rule (
  id             SERIAL PRIMARY KEY,
  service_id     INT NOT NULL REFERENCES service(id),
  version        INT NOT NULL,
  effective_from TIMESTAMPTZ NOT NULL,
  parties        JSONB NOT NULL,   -- [{party:'AGENCY'|'PARTNER', type:'PERCENT'|'FLAT', value, account, dfsp, priority}]
  hub_fee        JSONB NOT NULL,   -- {type, value}
  dfsp_fee       JSONB NOT NULL,   -- {type, value}
  treasury_account TEXT NOT NULL,
  treasury_dfsp    TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by     TEXT NOT NULL,
  UNIQUE (service_id, version)
);

CREATE TABLE IF NOT EXISTS payment_obligation (
  reference     TEXT PRIMARY KEY,
  agency_id     INT NOT NULL REFERENCES agency(id),
  service_id    INT NOT NULL REFERENCES service(id),
  payment_type  TEXT NOT NULL,
  taxpayer_name TEXT NOT NULL,
  amount_due    NUMERIC(18,2) NOT NULL,
  currency      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID','RESERVED','PAID','CANCELLED')),
  reserved_transfer_id UUID,
  reserved_until TIMESTAMPTZ,
  payer_dfsp_id TEXT,
  transfer_id   UUID,
  paid_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipt (
  receipt_no   TEXT PRIMARY KEY,
  reference    TEXT NOT NULL REFERENCES payment_obligation(reference),
  transfer_id  UUID NOT NULL,
  party        TEXT NOT NULL CHECK (party IN ('CITIZEN','AGENCY')),
  service_name TEXT NOT NULL,
  amount       NUMERIC(18,2) NOT NULL,
  currency     TEXT NOT NULL,
  issued_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS split_record (
  transfer_id   UUID PRIMARY KEY,
  reference     TEXT NOT NULL,
  agency_id     INT NOT NULL,
  payment_type  TEXT NOT NULL,
  service_id    INT NOT NULL,
  rule_id       INT NOT NULL,
  rule_version  INT NOT NULL,
  currency      TEXT NOT NULL,
  gross         NUMERIC(18,2) NOT NULL,
  agency_share  NUMERIC(18,2) NOT NULL,
  partner_share NUMERIC(18,2) NOT NULL,
  net_government NUMERIC(18,2) NOT NULL,
  hub_fee       NUMERIC(18,2) NOT NULL,
  dfsp_fee      NUMERIC(18,2) NOT NULL,
  treasury_share NUMERIC(18,2) NOT NULL,
  payer_dfsp_id TEXT NOT NULL,
  review_flag   BOOLEAN NOT NULL DEFAULT false,
  review_reason TEXT,
  committed_at  TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (review_flag OR agency_share + partner_share + hub_fee + dfsp_fee + treasury_share = gross)
);
CREATE INDEX IF NOT EXISTS split_record_committed_idx ON split_record(agency_id, committed_at);

CREATE TABLE IF NOT EXISTS distribution (
  id          SERIAL PRIMARY KEY,
  agency_id   INT NOT NULL,
  currency    TEXT NOT NULL,
  period_from TIMESTAMPTZ NOT NULL,
  period_to   TIMESTAMPTZ NOT NULL,
  party       TEXT NOT NULL,
  account     TEXT,
  dfsp_id     TEXT,
  amount      NUMERIC(18,2) NOT NULL,
  status      TEXT NOT NULL,
  transfer_id UUID,
  error_code  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by  TEXT NOT NULL
);

-- ---------- Shared ----------
CREATE TABLE IF NOT EXISTS audit_log (
  id        BIGSERIAL PRIMARY KEY,
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL,
  entity    TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details   JSONB,
  at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is insert-only', TG_TABLE_NAME;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_ro ON audit_log;
CREATE TRIGGER audit_log_ro BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS split_record_ro ON split_record;
CREATE TRIGGER split_record_ro BEFORE UPDATE OR DELETE ON split_record FOR EACH ROW EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS split_rule_ro ON split_rule;
CREATE TRIGGER split_rule_ro BEFORE UPDATE OR DELETE ON split_rule FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------- Mock hub (used only when MOJALOOP_MODE=mock) ----------
CREATE TABLE IF NOT EXISTS mock_position (
  fsp_id   TEXT NOT NULL,
  currency TEXT NOT NULL,
  ndc      NUMERIC(18,2) NOT NULL,
  position NUMERIC(18,2) NOT NULL DEFAULT 0,  -- positive = net debit
  PRIMARY KEY (fsp_id, currency)
);
CREATE TABLE IF NOT EXISTS mock_party (
  id_type   TEXT NOT NULL,
  id_value  TEXT NOT NULL,
  fsp_id    TEXT NOT NULL,
  name      TEXT NOT NULL,
  balance   JSONB,                           -- account balances for payer-side citizens {"USD":"100.00"}
  behaviour TEXT,                            -- REJECT | TIMEOUT for exception demos
  PRIMARY KEY (id_type, id_value)
);
CREATE TABLE IF NOT EXISTS mock_window (
  id        SERIAL PRIMARY KEY,
  state     TEXT NOT NULL,                   -- OPEN | CLOSED | SETTLED
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS mock_transfer (
  transfer_id UUID PRIMARY KEY,
  payer_fsp   TEXT NOT NULL,
  payee_fsp   TEXT NOT NULL,
  payee_id    TEXT,
  amount      NUMERIC(18,2) NOT NULL,
  currency    TEXT NOT NULL,
  state       TEXT NOT NULL,                 -- COMMITTED | ABORTED
  error_code  TEXT,
  window_id   INT,
  note        TEXT,
  extensions  JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Pivotal mode: every transfer this app sends or receives through the Pivotal connector.
-- The switch's own state for each one is read back with GET /secured/transferStatus for reconciliation.
CREATE TABLE IF NOT EXISTS pivotal_transfer (
  transfer_id   UUID PRIMARY KEY,               -- internal form of the switch transfer ID
  pivotal_id    TEXT NOT NULL,                  -- the ID exactly as Pivotal issued it (26 character ULID)
  direction     TEXT NOT NULL,                  -- OUTBOUND | INBOUND
  purpose       TEXT NOT NULL,                  -- G2P | P2G | DISTRIBUTION
  payer_fsp     TEXT,
  payee_fsp     TEXT,
  payee_id      TEXT,
  reference     TEXT,
  amount        NUMERIC(18,2) NOT NULL,
  currency      TEXT NOT NULL,
  state         TEXT NOT NULL,                  -- PENDING | COMPLETED | ABORTED | UNKNOWN as last seen
  switch_amount NUMERIC(18,2),                  -- amount the switch reported when the state became final
  switch_currency TEXT,
  confirmed_at  TIMESTAMPTZ,                    -- when transferStatus confirmed a final state
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pivotal_transfer_created_idx ON pivotal_transfer(created_at);

-- An unpaid reference can be cancelled by the agency, so it can no longer be paid (it stays in the records).
ALTER TABLE payment_obligation ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE payment_obligation ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
ALTER TABLE payment_obligation ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE payment_obligation DROP CONSTRAINT IF EXISTS payment_obligation_status_check;
ALTER TABLE payment_obligation ADD CONSTRAINT payment_obligation_status_check CHECK (status IN ('UNPAID','RESERVED','PAID','CANCELLED'));

-- ---------- Notifications and support (additive: nothing above is changed) ----------
ALTER TABLE app_user ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE payment_obligation ADD COLUMN IF NOT EXISTS citizen_msisdn TEXT;
ALTER TABLE payment_obligation ADD COLUMN IF NOT EXISTS citizen_email TEXT;
ALTER TABLE payment_obligation ADD COLUMN IF NOT EXISTS due_date DATE;

-- Per agency: channels on or off, reminder timing, contact details shown to citizens, sender name.
CREATE TABLE IF NOT EXISTS agency_settings (
  agency_id     INT PRIMARY KEY REFERENCES agency(id),
  sms_on        BOOLEAN NOT NULL DEFAULT true,
  email_on      BOOLEAN NOT NULL DEFAULT true,
  reminder_days INT NOT NULL DEFAULT 2 CHECK (reminder_days BETWEEN 0 AND 60),
  support_phone TEXT,
  support_email TEXT,
  sender_name   TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    TEXT
);

-- Every SMS, email and in-app message sent by the notification service (G2P-13 beneficiary SMS stay in "notification").
CREATE TABLE IF NOT EXISTS message (
  id          BIGSERIAL PRIMARY KEY,
  channel     TEXT NOT NULL CHECK (channel IN ('SMS','EMAIL','IN_APP')),
  type        TEXT NOT NULL,
  agency_id   INT,
  user_id     INT,                               -- in-app recipient
  recipient   TEXT NOT NULL,                     -- phone, email or username
  subject     TEXT,
  body        TEXT NOT NULL,
  item_type   TEXT,                              -- reference | batch | ticket
  item_id     TEXT,
  link        TEXT,
  status      TEXT NOT NULL,                     -- SIMULATED | OUTBOX | SENT | FAILED | DELIVERED (in-app)
  error       TEXT,
  attachment  TEXT,
  read_at     TIMESTAMPTZ,
  dedupe_key  TEXT UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_item_idx ON message(item_type, item_id);
CREATE INDEX IF NOT EXISTS message_user_idx ON message(user_id, read_at);

-- The notification service reacts to events in the audit trail after this point (set once, at the end of the trail
-- when the feature is installed, so past events are never sent). Each event it has handled is listed in notify_seen.
CREATE TABLE IF NOT EXISTS notify_cursor (
  id            INT PRIMARY KEY CHECK (id = 1),
  last_audit_id BIGINT NOT NULL
);
INSERT INTO notify_cursor (id, last_audit_id) SELECT 1, COALESCE(MAX(id), 0) FROM audit_log ON CONFLICT (id) DO NOTHING;
CREATE TABLE IF NOT EXISTS notify_seen (
  audit_id BIGINT PRIMARY KEY,
  seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Report a problem: one ticket per issue, with a message thread.
CREATE TABLE IF NOT EXISTS ticket (
  id            SERIAL PRIMARY KEY,
  agency_id     INT NOT NULL REFERENCES agency(id),
  subject       TEXT NOT NULL,
  item_type     TEXT,                            -- batch_record | reference | transfer
  item_ref      TEXT,
  transfer_id   TEXT,
  status        TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','RESOLVED')),
  opened_side   TEXT NOT NULL CHECK (opened_side IN ('AGENCY','CITIZEN','ADMIN')),
  opened_by     TEXT NOT NULL,
  contact_phone TEXT,
  contact_email TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ticket_message (
  id         SERIAL PRIMARY KEY,
  ticket_id  INT NOT NULL REFERENCES ticket(id),
  author     TEXT NOT NULL,
  role       TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- USSD feature-phone payments (extra). Agencies choose whether bill messages carry the USSD steps; the USSD page itself
-- is switched on per server with USSD_ENABLED.
ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS ussd_on BOOLEAN NOT NULL DEFAULT true;

-- Payroll integrity check (ghost workers, extra). Flags only: it never blocks, edits or pays anything.
ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS integrity_l1_on BOOLEAN NOT NULL DEFAULT true;  -- checks on GoPay's own records
ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS integrity_l2_on BOOLEAN NOT NULL DEFAULT true;  -- "Verify names on the switch"
-- The account holder name the switch returned for each record, compared with the payroll name.
CREATE TABLE IF NOT EXISTS integrity_name_check (
  record_id    INT PRIMARY KEY REFERENCES batch_record(id),
  batch_id     INT NOT NULL REFERENCES batch(id),
  switch_name  TEXT,
  switch_fsp   TEXT,
  score        INT,
  verdict      TEXT NOT NULL CHECK (verdict IN ('MATCH','POSSIBLE_MATCH','MISMATCH','NOT_REGISTERED')),
  error_code   TEXT,
  error_reason TEXT,
  checked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_by   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS integrity_name_check_batch_idx ON integrity_name_check(batch_id);

-- Pay codes and Pay now links (extra, PAY_CODES_ENABLED). A 6-digit code that points to one reference.
CREATE TABLE IF NOT EXISTS pay_code (
  code       CHAR(6) PRIMARY KEY,
  reference  TEXT NOT NULL UNIQUE REFERENCES payment_obligation(reference),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Attach the QR payment notice to bill and reminder emails (per agency; on by default).
ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS qr_on BOOLEAN NOT NULL DEFAULT true;
-- Official branded receipt (OFFICIAL_RECEIPTS_ENABLED): a random link token per receipt, and how the citizen paid.
CREATE TABLE IF NOT EXISTS receipt_link (
  token      TEXT PRIMARY KEY,
  receipt_no TEXT NOT NULL UNIQUE REFERENCES receipt(receipt_no),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payment_channel (
  transfer_id  TEXT PRIMARY KEY,
  payer_masked TEXT,
  channel      TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Create a payment batch in the portal (MANUAL_BATCH_ENABLED): where a batch came from, and the maker's drafts.
ALTER TABLE batch ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'File';
CREATE TABLE IF NOT EXISTS batch_draft (
  id          SERIAL PRIMARY KEY,
  agency_id   INT NOT NULL REFERENCES agency(id),
  created_by  TEXT NOT NULL,
  name        TEXT NOT NULL,
  period      TEXT,
  purpose     TEXT,
  currency    TEXT NOT NULL,
  rows        JSONB NOT NULL DEFAULT '[]',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS batch_draft_owner_idx ON batch_draft(agency_id, created_by);
-- Dashboards (DASHBOARDS_ENABLED): summary queries by date.
CREATE INDEX IF NOT EXISTS batch_created_idx ON batch(agency_id, created_at);
CREATE INDEX IF NOT EXISTS batch_record_completed_idx ON batch_record(completed_at);
CREATE INDEX IF NOT EXISTS obligation_agency_created_idx ON payment_obligation(agency_id, created_at);
CREATE INDEX IF NOT EXISTS obligation_agency_paid_idx ON payment_obligation(agency_id, paid_at);
CREATE INDEX IF NOT EXISTS audit_log_action_at_idx ON audit_log(action, at);
CREATE INDEX IF NOT EXISTS message_created_idx ON message(created_at);
-- Full audit log (AUDIT_LOG_UI_ENABLED): sign-ins, failed sign-ins, payment steps before money moves and other actions the
-- audit_log does not already hold. Insert-only, like audit_log and the split records. Never holds passwords, PINs or tokens.
CREATE TABLE IF NOT EXISTS activity_log (
  id         BIGSERIAL PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor      TEXT NOT NULL,
  role       TEXT,
  agency_id  INT,
  action     TEXT NOT NULL,
  category   TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  result     TEXT NOT NULL DEFAULT 'success',
  reason     TEXT,
  channel    TEXT,
  ip         TEXT,
  details    JSONB
);
CREATE INDEX IF NOT EXISTS activity_log_at_idx ON activity_log(at);
CREATE INDEX IF NOT EXISTS activity_log_entity_idx ON activity_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS activity_log_actor_idx ON activity_log(actor, at);
CREATE INDEX IF NOT EXISTS activity_log_action_idx ON activity_log(action, at);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log(at);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log(entity, entity_id);
DROP TRIGGER IF EXISTS activity_log_ro ON activity_log;
CREATE TRIGGER activity_log_ro BEFORE UPDATE OR DELETE ON activity_log FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Real SMS and email to real phones and inboxes (SMS_PROVIDER, EMAIL_PROVIDER; unused while both are simulated).
-- One row per real delivery attempt of an outbox message. Only a masked number or address is kept (****1234, a***@x.org).
CREATE TABLE IF NOT EXISTS real_delivery (
  id           BIGSERIAL PRIMARY KEY,
  message_id   BIGINT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('SMS','EMAIL')),
  provider     TEXT NOT NULL,                     -- android_gateway | africastalking | twilio | smtp
  to_masked    TEXT NOT NULL,
  status       TEXT NOT NULL,                     -- QUEUED | SENT | DELIVERED | FAILED | FALLBACK | SKIPPED_LIMIT | SKIPPED_NOT_ALLOWED
  provider_ref TEXT,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS real_delivery_message ON real_delivery (message_id);
CREATE INDEX IF NOT EXISTS real_delivery_recent ON real_delivery (channel, created_at);
