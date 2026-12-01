-- Vantage-ARS v2 — the desk data model.
--
-- Canonical records for the whole enquiry-to-receipt path:
--   Contact -> Enquiry -> Message -> Quote -> Job -> Invoice -> Deposit
-- plus the governor Policy, append-only ActionLog, KnowledgeItem and ToolResult.
--
-- Every row is created by a real event. Nothing here is seeded except the
-- published rate card and the governor's starting limits, which are
-- configuration rather than customer records.

create table if not exists contacts (
  id text primary key,
  name text not null,
  email text not null,
  phone text,
  company text,
  -- form | chat | email | voicemail | payment | tool
  source text not null,
  consent_to_contact boolean not null default false,
  trust_score integer not null default 0,
  -- Set when an invoice reaches the +7 day overdue step: new work pauses.
  work_paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists contacts_email_idx on contacts (lower(email));

create table if not exists enquiries (
  id text primary key,
  contact_id text not null,
  service_line text,
  started_when timestamptz not null default now(),
  message text not null,
  -- form | chat | email | voicemail | payment
  channel text not null,
  -- new | qualified | handed_off | quoted | accepted | in_progress |
  -- delivered | invoiced | paid | closed | rejected
  status text not null default 'new',
  score integer not null default 0,
  urgency text not null default 'normal',
  technical_complexity text not null default 'unknown',
  risk_score integer not null default 0,
  next_best_action text,
  confidence numeric not null default 0,
  -- JSON array of strings: injection, spam, consent_missing, ...
  flags text not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists enquiries_status_idx on enquiries (status, started_when desc);
create index if not exists enquiries_contact_idx on enquiries (contact_id, started_when desc);

create table if not exists messages (
  id text primary key,
  enquiry_id text not null,
  -- in | out
  direction text not null,
  channel text not null,
  subject text not null default '',
  body text not null,
  headers text not null default '',
  received_at timestamptz not null default now(),
  agent text,
  -- Null means the office drafted it but a human has not approved a send.
  approved_by text,
  created_at timestamptz not null default now()
);

create index if not exists messages_enquiry_idx on messages (enquiry_id, received_at desc);

create table if not exists rate_cards (
  id text primary key,
  service_line text not null unique,
  unit text not null,
  -- Null price means "scoped written quote"; money.ts refuses to price it.
  price_zar numeric(12, 2),
  scope_text text not null,
  exclusions text not null default '',
  vat_rule text not null default 'VAT only where the written quote says so.',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists quotes (
  id text primary key,
  enquiry_id text not null,
  number text not null unique,
  rate_card_id text,
  scope text not null,
  hours numeric(10, 2) not null default 0,
  total_zar numeric(12, 2) not null default 0,
  vat_zar numeric(12, 2) not null default 0,
  valid_until date,
  -- draft | sent | accepted | expired | declined
  status text not null default 'draft',
  accepted_at timestamptz,
  acceptance_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists quotes_enquiry_idx on quotes (enquiry_id, created_at desc);

create table if not exists jobs (
  id text primary key,
  quote_id text not null unique,
  -- accepted | in_progress | delivered | closed
  status text not null default 'accepted',
  accepted_scope text not null,
  deliverable_text text,
  deliverable_hash text,
  deliverable_version integer not null default 1,
  hours_logged numeric(10, 2) not null default 0,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists invoices (
  id text primary key,
  job_id text not null,
  number text not null unique,
  lines text not null default '[]',
  total_zar numeric(12, 2) not null,
  vat_zar numeric(12, 2) not null default 0,
  due_date date not null,
  -- sent | part_paid | paid | overdue
  status text not null default 'sent',
  reference text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists invoices_status_idx on invoices (status, due_date);

create table if not exists deposits (
  id text primary key,
  source_message text,
  amount_zar numeric(12, 2) not null,
  reference_text text not null default '',
  received_at timestamptz not null,
  matched_invoice text,
  -- matched | unmatched | ambiguous
  match_status text not null default 'unmatched',
  -- exact | fuzzy | amount_only | duplicate | manual
  match_method text not null default 'amount_only',
  raw text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists deposits_status_idx on deposits (match_status, received_at desc);

create table if not exists policy (
  key text primary key,
  value text not null,
  note text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists action_log (
  id text primary key,
  agent text not null,
  action text not null,
  target text not null default '',
  input_hash text not null default '',
  result text not null default '',
  -- allow | deny | hold
  governor_decision text not null,
  created_at timestamptz not null default now()
);

create index if not exists action_log_created_idx on action_log (created_at desc);

create table if not exists reports (
  id text primary key,
  -- daily | weekly | monthly
  type text not null,
  body text not null,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists knowledge_items (
  id text primary key,
  source_job text not null,
  title text not null,
  problem text not null,
  solution text not null,
  tags text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists tool_results (
  id text primary key,
  tool_name text not null,
  input text not null default '',
  output text not null default '',
  enquiry_id text,
  created_at timestamptz not null default now()
);

create table if not exists desk_events (
  id text primary key,
  type text not null,
  entity text not null,
  entity_id text not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  last_error text not null default ''
);

create index if not exists desk_events_pending_idx on desk_events (processed_at, created_at);

-- The existing subscriptions table predates the v2 contact model. Add the two
-- v2 fields rather than duplicating the table.
alter table subscriptions add column if not exists contact_id text;
alter table subscriptions add column if not exists next_report_date date;

-- AgentRun gained the fields v2 records for every model call.
alter table agent_runs add column if not exists items_processed integer not null default 0;
alter table agent_runs add column if not exists errors text not null default '';
alter table agent_runs add column if not exists model_used text;
alter table agent_runs add column if not exists tokens_used integer not null default 0;
alter table agent_runs add column if not exists latency_ms integer not null default 0;

-- Published rate card, exactly as published. No invented lines, no invented
-- prices. AI workflow automation carries no price because it is scoped in a
-- written quote.
insert into rate_cards (id, service_line, unit, price_zar, scope_text, exclusions, vat_rule)
values
  ('rc-voip', 'VoIP and telecoms', 'hour (remote)', 690.00,
   'Remote VoIP and telecoms engineering. Remote work from R690 per hour.',
   'Carrier access, handsets and travel are not included.',
   'VAT only where the written quote says so.'),
  ('rc-networking', 'Networking', 'small job (fixed after written quote)', 1380.00,
   'Small networking jobs are estimated between R1,380 and R3,450, then fixed in a written quote.',
   'Cabling materials, carrier circuits and after-hours call-outs are not included.',
   'VAT only where the written quote says so.'),
  ('rc-infrastructure', 'IT infrastructure', 'hour (remote)', 690.00,
   'IT infrastructure work from R690 per hour remote, fixed after discovery.',
   'Hardware, licences and vendor support contracts are not included.',
   'VAT only where the written quote says so.'),
  ('rc-managed', 'Managed services', 'month (remote)', 2750.00,
   'Managed services at R2,750 per month, remote only. No uptime promise.',
   'On-site attendance, hardware and third-party licences are not included. No uptime promise is given.',
   'VAT only where the written quote says so.'),
  ('rc-cloud', 'Cloud and email', 'hour (remote)', 690.00,
   'Cloud and email work from R690 per hour remote.',
   'Microsoft 365 and Google licences are billed by the vendor, not by Vantage-ARS.',
   'VAT only where the written quote says so.'),
  ('rc-security', 'Security and continuity', 'fixed review', 1725.00,
   'A fixed R1,725 security and continuity review. No penetration testing.',
   'Penetration testing, exploitation and certification are excluded.',
   'VAT only where the written quote says so.'),
  ('rc-backup', 'Backup and recovery', 'fixed review', 1380.00,
   'A fixed R1,380 backup and recovery review. No recovery guarantee.',
   'Data recovery from failed media is excluded. No recovery guarantee is given.',
   'VAT only where the written quote says so.'),
  ('rc-ai', 'AI workflow automation', 'scoped written quote', null,
   'AI workflow automation is priced only in a scoped written quote after discovery.',
   'Model usage, licences and third-party API costs are quoted separately.',
   'VAT only where the written quote says so.'),
  ('rc-onsite', 'On-site', 'hour', 805.00,
   'On-site work at R805 per hour. Two-hour minimum.',
   'Travel outside Gauteng, after-hours rates and materials are quoted separately.',
   'VAT only where the written quote says so.')
on conflict (id) do nothing;

-- Governor starting limits (Section 10). Loosened only by the owner, one
-- approved change at a time.
insert into policy (key, value, note)
values
  ('KILL_SWITCH_OUTBOUND', 'false', 'When true, all outbound mail stops except KEY and VANTAGE notices to the owner.'),
  ('HOLD_OVER_ZAR', '5000', 'Any single action over R5,000 waits for the owner.'),
  ('DAILY_ACTION_CAP', '20', 'More than 20 actions in a day holds the rest for the owner.'),
  ('OUTBOUND_PER_ENQUIRY_DAY', '3', 'More than 3 outbound emails per enquiry per day holds.'),
  ('TRUSTED_QUOTE_AUTO_APPROVE_ZAR', '5000', 'A paid customer may have quotes under this value auto-approved when they are inside the rate card and scope.'),
  ('OVERDUE_REMINDER_DAYS', '0,7,14,21', 'Reminder ladder in days after the due date.'),
  ('QUOTE_NUDGE_DAYS', '3,7', 'Days after a quote is sent before a nudge, then the quote is closed.'),
  ('BANK_FEED', 'none', 'Read-only deposit source: open_banking | alerts | statement | none. No payment scope exists.'),
  ('PAYMENTS_INBOX', 'payments@vantage-ars.co.za', 'Forwarded bank deposit alerts are observed here, read-only.')
on conflict (key) do nothing;
