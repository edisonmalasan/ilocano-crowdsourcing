-- Additive withdrawal reference, preview/confirm RPCs, minimal audit log, and 2026-12-18-v3 consent checks.
-- Plain PostgreSQL only (runs on both hosted Supabase and CI PGlite). Preserves all existing research rows,
-- historical consent receipts, and the manual reset script's non-cascading truncate invariant.

do $$
declare
  missing text[];
begin
  select pg_catalog.array_agg(required.need)
    into missing
    from (
      values
        ('public.dataset_entries'),
        ('public.validators'),
        ('public.validation_sessions'),
        ('public.validation_batches'),
        ('public.batch_entries'),
        ('public.validations'),
        ('public.entry_reservations')
    ) as required(need)
   where pg_catalog.to_regclass(required.need) is null;

  if missing is not null then
    raise exception 'withdrawal_and_consent_v3 precondition: missing relation(s): %',
      pg_catalog.array_to_string(missing, ', ');
  end if;

  if pg_catalog.to_regprocedure('public.record_attempt_consent_v2(text, text, timestamptz)') is null
     or pg_catalog.to_regprocedure('public.allocate_validation_batch_v3(text, text, integer, integer, timestamptz)') is null
     or pg_catalog.to_regprocedure('public.allocate_validation_batch_v5(text, text, integer, integer, timestamptz)') is null
     or pg_catalog.to_regprocedure('public.allocate_validation_batch_v6(text, text, integer, integer, timestamptz)') is null
     or pg_catalog.to_regprocedure('public.renew_validation_batch_v1(text, text, integer)') is null
     or pg_catalog.to_regprocedure('public.start_validation_batch_v1(text, text, integer, integer, timestamptz)') is null
     or pg_catalog.to_regprocedure('public.submit_validation_response_v3(text, text, text, text, text, text, text, timestamptz)') is null then
    raise exception 'withdrawal_and_consent_v3 precondition: required prior RPCs are not installed';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 1. Service-only withdrawal tables (deny-all RLS; no public/anon/auth access)
-- ---------------------------------------------------------------------------

-- Per-attempt 128-bit random withdrawal reference code, separate from VAL_/BAT_ credentials.
-- Deliberately carries no FK into `validators` so the manual reset script's non-cascading
-- TRUNCATE safety invariant remains intact; referential lifecycle is serialized by the RPCs.
create table public.withdrawal_references (
  validator_id   text        primary key,
  reference_code text        not null unique,
  created_at     timestamptz not null default pg_catalog.clock_timestamp(),

  constraint withdrawal_references_validator_format
    check (validator_id ~ '^VAL_[0-9a-f]{32}$'),
  constraint withdrawal_references_code_format
    check (reference_code ~ '^[0-9a-f]{32}$')
);

comment on table public.withdrawal_references is
  'Service-only mapping from active 128-bit participation attempt ID to private 128-bit withdrawal reference code.';

-- Short-lived, single-use confirmation tickets bound to the authenticated researcher session,
-- target attempt, and previewed batch/answer counts. Stores only the SHA-256 digest of the ticket.
create table public.withdrawal_tickets (
  ticket_hash      text        primary key,
  validator_id     text        not null,
  session_digest   text        not null,
  expected_batches integer     not null,
  expected_answers integer     not null,
  created_at       timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at       timestamptz not null,
  consumed_at      timestamptz,

  constraint withdrawal_tickets_hash_format
    check (ticket_hash ~ '^[0-9a-f]{64}$'),
  constraint withdrawal_tickets_validator_format
    check (validator_id ~ '^VAL_[0-9a-f]{32}$'),
  constraint withdrawal_tickets_session_digest_not_blank
    check (
      pg_catalog.length(
        pg_catalog.btrim(
          session_digest,
          U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
        )
      ) > 0
      and pg_catalog.char_length(session_digest) <= 512
    ),
  constraint withdrawal_tickets_expected_batches_non_negative
    check (expected_batches >= 0),
  constraint withdrawal_tickets_expected_answers_non_negative
    check (expected_answers >= 0)
);

create index withdrawal_tickets_expires_at_idx
  on public.withdrawal_tickets (expires_at);

comment on table public.withdrawal_tickets is
  'Service-only short-lived single-use withdrawal confirmation tickets bound to researcher session digest and previewed counts.';

-- Minimal anonymous audit log: records ONLY event ID, time, action, and outcome.
-- Never records reference codes, attempt IDs, session digests, emails, or response text.
create table public.withdrawal_audit_events (
  id          bigint      generated always as identity primary key,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  action      text        not null,
  outcome     text        not null,

  constraint withdrawal_audit_events_action_known
    check (action in ('preview_withdrawal', 'confirm_withdrawal')),
  constraint withdrawal_audit_events_outcome_known
    check (outcome in ('found', 'not_found', 'removed', 'stale', 'invalid'))
);

comment on table public.withdrawal_audit_events is
  'Minimal anonymous audit log for withdrawal lookups and confirmations. Holds only event ID, timestamp, action, and outcome.';

alter table public.withdrawal_references enable row level security;
alter table public.withdrawal_tickets enable row level security;
alter table public.withdrawal_audit_events enable row level security;

revoke all on public.withdrawal_references, public.withdrawal_tickets, public.withdrawal_audit_events
  from public, anon, authenticated;
grant all on public.withdrawal_references, public.withdrawal_tickets, public.withdrawal_audit_events
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. Update SQL consent checks to 2026-12-18-v3 (preserving existing receipts)
--    and serialize active attempt mutations with withdrawal on sadino:attempt:<id>.
-- ---------------------------------------------------------------------------

create or replace function public.record_attempt_consent_v2(
  p_validator_id    text,
  p_consent_version text,
  p_accepted_at     timestamptz
)
returns text
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_profile public.validators%rowtype;
begin
  if p_consent_version is distinct from '2026-12-18-v3' or p_accepted_at is null then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;
  if p_validator_id is null then
    return 'absent';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );

  select * into v_profile from public.validators where id = p_validator_id for update;
  if not found then return 'absent'; end if;
  if v_profile.ilocano_proficiency is null then return 'not_screened'; end if;
  if v_profile.consent_version = p_consent_version and v_profile.consent_accepted_at is not null then
    return 'accepted';
  end if;

  update public.validators
     set consent_version = p_consent_version,
         consent_accepted_at = p_accepted_at
   where id = p_validator_id;

  return 'accepted';
end;
$fn$;

revoke all on function public.record_attempt_consent_v2(text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.record_attempt_consent_v2(text, text, timestamptz)
  to service_role;

create or replace function public.allocate_validation_batch_v3(
  p_validator_id text,
  p_batch_id     text,
  p_batch_size   integer,
  p_ttl_seconds  integer,
  p_created_at   timestamptz
)
returns table (entry_id text, entry_position integer)
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_size integer := greatest(p_batch_size, 1);
  v_ttl  integer := greatest(p_ttl_seconds, 1);

  v_seen    text[] := '{}';
  v_granted text[] := '{}';
  v_picked  text[];
  v_won     text[];
  v_round   integer;
begin
  if p_validator_id is null then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );

  perform 1
     from public.validators v
    where v.id = p_validator_id
      and v.consent_version = '2026-12-18-v3'
      and v.consent_accepted_at is not null
      for share;
  if not found then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;

  for v_round in 1..3 loop
    exit when pg_catalog.cardinality(v_granted) >= v_size;

    select coalesce(pg_catalog.array_agg(picked.id), '{}')
      into v_picked
      from (
        select e.id
          from public.dataset_entries as e
         where e.is_active
           and not (
                 exists (select 1
                           from public.validations as v
                          where v.dataset_entry_id = e.id
                            and v.evaluation in ('correct_natural', 'correct_unnatural', 'incorrect')
                            and (v.evaluation = 'correct_natural'
                                 or pg_catalog.btrim(coalesce(v.corrected_instruction, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> ''))
             and exists (select 1
                           from public.validations as v
                          where v.dataset_entry_id = e.id
                            and v.evaluation in ('correct_natural', 'correct_unnatural', 'incorrect')
                            and pg_catalog.btrim(coalesce(v.english_translation, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')
             and exists (select 1
                           from public.validations as v
                          where v.dataset_entry_id = e.id
                            and v.evaluation in ('correct_natural', 'correct_unnatural', 'incorrect')
                            and pg_catalog.btrim(coalesce(v.filipino_translation, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')
             )
           and not exists (select 1
                             from public.validations as v
                            where v.dataset_entry_id = e.id
                              and v.validator_id = p_validator_id)
           and not exists (select 1
                             from public.batch_entries as be
                             join public.validation_batches as b on b.id = be.batch_id
                            where be.dataset_entry_id = e.id
                              and b.validator_id = p_validator_id)
           and not exists (select 1
                             from public.entry_reservations as r
                            where r.entry_id = e.id
                              and r.validator_id <> p_validator_id
                              and r.expires_at > pg_catalog.now())
           and not (e.id = any (v_seen))
         order by pg_catalog.random()
         limit (v_size - pg_catalog.cardinality(v_granted))
      ) as picked;

    exit when pg_catalog.cardinality(v_picked) = 0;

    select coalesce(pg_catalog.array_agg(won.entry_id), '{}')
      into v_won
      from public.claim_entry_reservations(p_validator_id, v_picked, v_ttl) as won;

    v_seen := v_seen || v_picked;
    v_granted := v_granted || v_won;

    exit when pg_catalog.cardinality(v_won) = 0;
  end loop;

  if pg_catalog.cardinality(v_granted) = 0 then
    return;
  end if;

  insert into public.validation_batches as b (id, validator_id, created_at)
  values (p_batch_id, p_validator_id, p_created_at);

  insert into public.batch_entries as be (batch_id, dataset_entry_id, position)
  select p_batch_id, g.id, g.ord
    from pg_catalog.unnest(v_granted) with ordinality as g(id, ord);

  return query
    select be.dataset_entry_id as entry_id, be.position as entry_position
      from public.batch_entries as be
     where be.batch_id = p_batch_id
     order by be.position;
end;
$fn$;

revoke all on function public.allocate_validation_batch_v3(text, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.allocate_validation_batch_v3(text, text, integer, integer, timestamptz)
  to service_role;

create or replace function public.allocate_validation_batch_v5(
  p_validator_id text,
  p_batch_id     text,
  p_batch_size   integer,
  p_ttl_seconds  integer,
  p_created_at   timestamptz
)
returns table (
  entry_id           text,
  entry_position     integer,
  entry_category     text,
  entry_instruction  text,
  entry_origin       text,
  entry_destination  text,
  entry_transit_mode text
)
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_size integer := greatest(p_batch_size, 1);
  v_ttl  integer := greatest(p_ttl_seconds, 1);
  v_seen    text[] := '{}';
  v_granted text[] := '{}';
  v_picked  text[];
  v_won     text[];
  v_round   integer;
begin
  if p_validator_id is null then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );

  perform 1
     from public.validators v
    where v.id = p_validator_id
      and v.consent_version = '2026-12-18-v3'
      and v.consent_accepted_at is not null
      for share;
  if not found then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;

  for v_round in 1..2 loop
    exit when pg_catalog.cardinality(v_granted) >= v_size;

    select coalesce(pg_catalog.array_agg(picked.id), '{}')
      into v_picked
      from (
        select e.id
          from public.dataset_entries as e
         where e.is_active
           and not (
                 exists (select 1
                           from public.validations as v
                          where v.dataset_entry_id = e.id
                            and v.evaluation in ('correct_natural', 'correct_unnatural', 'incorrect')
                            and (v.evaluation = 'correct_natural'
                                 or pg_catalog.btrim(coalesce(v.corrected_instruction, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> ''))
               and exists (select 1
                           from public.validations as v
                          where v.dataset_entry_id = e.id
                            and v.evaluation in ('correct_natural', 'correct_unnatural', 'incorrect')
                            and pg_catalog.btrim(coalesce(v.english_translation, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')
               and exists (select 1
                           from public.validations as v
                          where v.dataset_entry_id = e.id
                            and v.evaluation in ('correct_natural', 'correct_unnatural', 'incorrect')
                            and pg_catalog.btrim(coalesce(v.filipino_translation, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')
               )
           and not exists (select 1
                            from public.validations as v
                           where v.dataset_entry_id = e.id
                             and v.validator_id = p_validator_id)
           and not exists (select 1
                            from public.batch_entries as be
                            join public.validation_batches as b on b.id = be.batch_id
                           where be.dataset_entry_id = e.id
                             and b.validator_id = p_validator_id)
           and not exists (select 1
                            from public.entry_reservations as r
                           where r.entry_id = e.id
                             and r.validator_id <> p_validator_id
                             and r.expires_at > pg_catalog.now())
           and not (e.id = any (v_seen))
         order by md5(e.id || p_validator_id || p_batch_id)
         limit (v_size - pg_catalog.cardinality(v_granted))
       ) as picked;

    exit when pg_catalog.cardinality(v_picked) = 0;

    select coalesce(pg_catalog.array_agg(won.entry_id), '{}')
      into v_won
      from public.claim_entry_reservations(p_validator_id, v_picked, v_ttl) as won;

    v_seen := v_seen || v_picked;
    v_granted := v_granted || v_won;

    exit when pg_catalog.cardinality(v_won) = 0;
  end loop;

  if pg_catalog.cardinality(v_granted) = 0 then
    return;
  end if;

  insert into public.validation_batches as b (id, validator_id, created_at)
  values (p_batch_id, p_validator_id, p_created_at);

  insert into public.batch_entries as be (batch_id, dataset_entry_id, position)
  select p_batch_id, g.id, g.ord
    from pg_catalog.unnest(v_granted) with ordinality as g(id, ord);

  return query
    select be.dataset_entry_id as entry_id,
           be.position as entry_position,
           de.category as entry_category,
           de.instruction as entry_instruction,
           de.origin as entry_origin,
           de.destination as entry_destination,
           de.transit_mode as entry_transit_mode
      from public.batch_entries as be
      join public.dataset_entries as de on de.id = be.dataset_entry_id
     where be.batch_id = p_batch_id
     order by be.position;
end;
$fn$;

revoke all on function public.allocate_validation_batch_v5(text, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.allocate_validation_batch_v5(text, text, integer, integer, timestamptz)
  to service_role;

create or replace function public.allocate_validation_batch_v6(
  p_validator_id text,
  p_batch_id     text,
  p_batch_size   integer,
  p_ttl_seconds  integer,
  p_created_at   timestamptz
)
returns table (
  entry_id           text,
  entry_position     integer,
  entry_category     text,
  entry_instruction  text,
  entry_origin       text,
  entry_destination  text,
  entry_transit_mode text,
  entry_transit_modes text[]
)
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_eligible text[];
  v_picked   text[];
  v_won      text[];
  v_seen     text[] := '{}';
  v_granted  text[] := '{}';
  v_round    integer;
  v_size     integer := least(greatest(p_batch_size, 1), 50);
begin
  if p_validator_id is null then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );

  perform 1
     from public.validators
    where id = p_validator_id
      and consent_version = '2026-12-18-v3'
      and consent_accepted_at is not null
      for share;
  if not found then
    raise exception using errcode = 'P0001', message = 'consent_required';
  end if;

  select coalesce(pg_catalog.array_agg(x.entry_id), '{}')
    into v_eligible
    from public.allocation_eligible_entries_v1(p_validator_id) x;

  for v_round in 1..3 loop
    exit when pg_catalog.cardinality(v_granted) >= v_size;
    select coalesce(pg_catalog.array_agg(x.id), '{}')
      into v_picked
      from (
        select e.id
          from public.dataset_entries e
          join pg_catalog.unnest(v_eligible) eligible(id) on eligible.id = e.id
         where not (e.id = any (v_seen))
           and not exists (
             select 1 from public.entry_reservations r
              where r.entry_id = e.id
                and r.validator_id <> p_validator_id
                and r.expires_at > pg_catalog.now()
           )
         order by pg_catalog.random()
         limit (v_size - pg_catalog.cardinality(v_granted))
         for update of e skip locked
      ) x;
    exit when pg_catalog.cardinality(v_picked) = 0;

    select coalesce(pg_catalog.array_agg(x.entry_id), '{}')
      into v_won
      from public.claim_entry_reservations(p_validator_id, v_picked, p_ttl_seconds) x;
    v_seen := v_seen || v_picked;
    select v_granted || coalesce(pg_catalog.array_agg(x.id order by x.ord), '{}')
      into v_granted
      from pg_catalog.unnest(v_picked) with ordinality x(id, ord)
     where x.id = any (v_won);
  end loop;

  if pg_catalog.cardinality(v_granted) = 0 then return; end if;

  insert into public.validation_batches(id, validator_id, created_at)
  values (p_batch_id, p_validator_id, p_created_at);

  insert into public.batch_entries(batch_id, dataset_entry_id, position)
  select p_batch_id, x.id, x.ord
    from pg_catalog.unnest(v_granted) with ordinality x(id, ord);

  return query
    select e.id, be.position, e.category, e.instruction, e.origin, e.destination, e.transit_mode, e.transit_modes
      from public.batch_entries be
      join public.dataset_entries e on e.id = be.dataset_entry_id
     where be.batch_id = p_batch_id
     order by be.position;
end;
$fn$;

revoke all on function public.allocate_validation_batch_v6(text, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.allocate_validation_batch_v6(text, text, integer, integer, timestamptz)
  to service_role;

create or replace function public.renew_validation_batch_v1(
  p_validator_id text,
  p_batch_id     text,
  p_ttl_seconds  integer
)
returns boolean
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_pending text[];
  v_won     text[];
begin
  if p_validator_id is null then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:start:' || p_validator_id, 0)
  );

  if p_ttl_seconds is null or p_ttl_seconds < 1 or p_ttl_seconds > 86400 then
    return false;
  end if;

  perform 1
     from public.validation_batches b
     join public.validators v on v.id = b.validator_id
    where b.id = p_batch_id
      and b.validator_id = p_validator_id
      and v.ilocano_proficiency is not null
      and v.consent_version = '2026-12-18-v3'
      and v.consent_accepted_at is not null
      for share of v;
  if not found then
    return false;
  end if;

  select pg_catalog.array_agg(be.dataset_entry_id order by be.dataset_entry_id)
    into v_pending
    from public.batch_entries be
   where be.batch_id = p_batch_id
     and not exists (
       select 1 from public.validations v
        where v.validator_id = p_validator_id
          and v.dataset_entry_id = be.dataset_entry_id
     );
  if v_pending is null then return true; end if;

  begin
    perform e.id from public.dataset_entries e
     where e.id = any (v_pending)
     order by e.id
     for update;
    if exists (select 1 from public.dataset_entries e where e.id = any (v_pending) and not e.is_active) then
      raise exception using errcode = 'P0101', message = 'recovery_unavailable';
    end if;
    select pg_catalog.array_agg(x.entry_id)
      into v_won
      from public.claim_entry_reservations(p_validator_id, v_pending, p_ttl_seconds) x;
    if coalesce(pg_catalog.cardinality(v_won), 0) <> pg_catalog.cardinality(v_pending) then
      raise exception using errcode = 'P0101', message = 'recovery_unavailable';
    end if;
    return true;
  exception when sqlstate 'P0101' then
    return false;
  end;
end;
$fn$;

revoke all on function public.renew_validation_batch_v1(text, text, integer)
  from public, anon, authenticated;
grant execute on function public.renew_validation_batch_v1(text, text, integer)
  to service_role;

create or replace function public.start_validation_batch_v1(
  p_validator_id text,
  p_batch_id     text,
  p_batch_size   integer,
  p_ttl_seconds  integer,
  p_created_at   timestamptz
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_profile   public.validators%rowtype;
  v_batch     text;
  v_entry     public.dataset_entries%rowtype;
  v_position  integer;
  v_total     integer;
  v_completed integer;
  v_resumed   boolean := false;
  v_placed    integer;
begin
  if p_validator_id is null or p_batch_id is null
     or p_validator_id !~ '^VAL_[0-9a-f]{32}$'
     or p_batch_id !~ '^BAT_[0-9a-f]{32}$'
     or p_batch_size is null or p_batch_size < 1 or p_batch_size > 50
     or p_ttl_seconds is null or p_ttl_seconds < 1 or p_ttl_seconds > 86400
     or p_created_at is null then
    return pg_catalog.jsonb_build_object('status', 'failed', 'reason', 'invalid');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:start:' || p_validator_id, 0)
  );

  select * into v_profile from public.validators where id = p_validator_id for share;
  if not found then
    return pg_catalog.jsonb_build_object('status', 'failed', 'reason', 'unknown_validator');
  end if;
  if v_profile.ilocano_proficiency is null then
    return pg_catalog.jsonb_build_object('status', 'failed', 'reason', 'screening_required');
  end if;
  if v_profile.consent_version is distinct from '2026-12-18-v3' or v_profile.consent_accepted_at is null then
    return pg_catalog.jsonb_build_object('status', 'failed', 'reason', 'consent_required');
  end if;

  select b.id
    into v_batch
    from public.validation_batches b
   where b.validator_id = p_validator_id
     and exists (
       select 1 from public.batch_entries be
        where be.batch_id = b.id
          and not exists (
            select 1 from public.validations v
             where v.validator_id = p_validator_id
               and v.dataset_entry_id = be.dataset_entry_id
          )
     )
   order by b.created_at desc, b.id desc
   limit 1;

  if v_batch is not null then
    v_resumed := public.renew_validation_batch_v1(p_validator_id, v_batch, p_ttl_seconds);
    if not v_resumed then v_batch := null; end if;
  end if;

  if v_batch is null then
    select count(*)
      into v_placed
      from public.allocate_validation_batch_v6(
        p_validator_id, p_batch_id, p_batch_size, p_ttl_seconds, p_created_at
      );
    if v_placed = 0 then
      if exists (select 1 from public.allocation_eligible_entries_v1(p_validator_id)) then
        return pg_catalog.jsonb_build_object('status', 'busy');
      end if;
      return pg_catalog.jsonb_build_object('status', 'exhausted');
    end if;
    v_batch := p_batch_id;
  end if;

  select count(*), count(v.id)
    into v_total, v_completed
    from public.batch_entries be
    left join public.validations v
      on v.dataset_entry_id = be.dataset_entry_id
     and v.validator_id = p_validator_id
   where be.batch_id = v_batch;

  select be.position
    into v_position
    from public.batch_entries be
   where be.batch_id = v_batch
     and not exists (
       select 1 from public.validations v
        where v.validator_id = p_validator_id
          and v.dataset_entry_id = be.dataset_entry_id
     )
   order by be.position
   limit 1;

  select e.*
    into strict v_entry
    from public.dataset_entries e
    join public.batch_entries be on be.dataset_entry_id = e.id
   where be.batch_id = v_batch
     and be.position = v_position;

  return pg_catalog.jsonb_build_object(
    'status', case when v_resumed then 'resumed' else 'started' end,
    'batchId', v_batch,
    'position', v_position,
    'total', v_total,
    'completedCount', v_completed,
    'entry', pg_catalog.jsonb_build_object(
      'id', v_entry.id,
      'category', v_entry.category,
      'instruction', v_entry.instruction,
      'origin', v_entry.origin,
      'destination', v_entry.destination,
      'transitMode', coalesce(pg_catalog.to_jsonb(v_entry.transit_modes), pg_catalog.to_jsonb(v_entry.transit_mode), 'null'::jsonb)
    )
  );
end;
$fn$;

revoke all on function public.start_validation_batch_v1(text, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.start_validation_batch_v1(text, text, integer, integer, timestamptz)
  to service_role;

create or replace function public.submit_validation_response_v3(
  p_response_id           text,
  p_batch_id              text,
  p_dataset_entry_id      text,
  p_evaluation            text,
  p_corrected_instruction text,
  p_english_translation   text,
  p_filipino_translation  text,
  p_created_at            timestamptz
)
returns table (
  status               text,
  response_id          text,
  reservation_released boolean,
  refusal_reason       text
)
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_validator text;
  v_member    boolean;
  v_stored_id text;
  v_released  boolean := false;
begin
  select b.validator_id
    into v_validator
    from public.validation_batches as b
   where b.id = p_batch_id;

  if v_validator is null then
    return query select 'refused'::text, null::text, false, 'unknown_batch'::text;
    return;
  end if;

  -- Serialize against concurrent withdrawal of this attempt before validating ownership or inserting.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || v_validator, 0)
  );

  perform 1
     from public.validators as v
    where v.id = v_validator
      for share;
  if not found or not exists (
    select 1
      from public.validation_batches as b
     where b.id = p_batch_id
       and b.validator_id = v_validator
  ) then
    return query select 'refused'::text, null::text, false, 'unknown_batch'::text;
    return;
  end if;

  if not exists (
    select 1 from public.validators v
     where v.id = v_validator
       and v.consent_version = '2026-12-18-v3'
       and v.consent_accepted_at is not null
  ) then
    return query select 'refused'::text, null::text, false, 'consent_required'::text;
    return;
  end if;

  select exists (
    select 1
      from public.batch_entries as e
     where e.batch_id = p_batch_id
       and e.dataset_entry_id = p_dataset_entry_id
  ) into v_member;

  if not v_member then
    return query select 'refused'::text, null::text, false, 'not_in_batch'::text;
    return;
  end if;

  insert into public.validations as v (
    id,
    validator_id,
    dataset_entry_id,
    batch_id,
    evaluation,
    corrected_instruction,
    english_translation,
    filipino_translation,
    created_at,
    updated_at
  )
  values (
    p_response_id,
    v_validator,
    p_dataset_entry_id,
    p_batch_id,
    p_evaluation,
    p_corrected_instruction,
    p_english_translation,
    p_filipino_translation,
    p_created_at,
    p_created_at
  )
  on conflict (validator_id, dataset_entry_id) do nothing
  returning v.id into v_stored_id;

  if found then
    begin
      perform public.release_entry_reservation(v_validator, p_dataset_entry_id);
      v_released := true;
    exception
      when others then
        v_released := false;
    end;
    return query select 'recorded'::text, v_stored_id, v_released, null::text;
    return;
  end if;

  select s.id
    into v_stored_id
    from public.validations as s
   where s.validator_id = v_validator
     and s.dataset_entry_id = p_dataset_entry_id;

  if v_stored_id is null then
    raise exception 'submit_validation_response_v3: conflicting insert left no row for '
      'validator batch % entry %', p_batch_id, p_dataset_entry_id;
  end if;

  begin
    perform public.release_entry_reservation(v_validator, p_dataset_entry_id);
    v_released := true;
  exception
    when others then
      v_released := false;
  end;

  return query select 'already_recorded'::text, v_stored_id, v_released, null::text;
  return;
end;
$fn$;

revoke all on function
  public.submit_validation_response_v3(text, text, text, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function
  public.submit_validation_response_v3(text, text, text, text, text, text, text, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Service-only withdrawal RPC contract
-- ---------------------------------------------------------------------------

create function public.withdrawal_reference(p_validator_id text)
returns text
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_code      text;
  v_candidate text;
  v_attempt   integer;
begin
  -- Proof of current 128-bit active attempt credential is required (legacy 8-hex is refused).
  if p_validator_id is null or p_validator_id !~ '^VAL_[0-9a-f]{32}$' then
    return null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || p_validator_id, 0)
  );

  perform 1
     from public.validators v
    where v.id = p_validator_id
      for share;
  if not found then
    return null;
  end if;

  if not exists (
    select 1
      from public.validations v
     where v.validator_id = p_validator_id
  ) then
    return null;
  end if;

  select wr.reference_code
    into v_code
    from public.withdrawal_references wr
   where wr.validator_id = p_validator_id;
  if found then
    return v_code;
  end if;

  for v_attempt in 1..16 loop
    v_candidate := pg_catalog.substr(
      pg_catalog.encode(
        pg_catalog.sha256(
          (pg_catalog.gen_random_uuid()::text || ':' || pg_catalog.gen_random_uuid()::text || ':' || v_attempt::text)::pg_catalog.bytea
        ),
        'hex'
      ),
      1,
      32
    );

    begin
      insert into public.withdrawal_references (validator_id, reference_code)
      values (p_validator_id, v_candidate)
      on conflict (validator_id) do nothing
      returning reference_code into v_code;

      if found then
        return v_code;
      end if;

      select wr.reference_code
        into v_code
        from public.withdrawal_references wr
       where wr.validator_id = p_validator_id;
      if found then
        return v_code;
      end if;
    exception when unique_violation then
      -- Reference code collision (2^-128 probability): retry with a fresh random value.
      null;
    end;
  end loop;

  raise exception 'withdrawal_reference_generation_failed';
end;
$fn$;

comment on function public.withdrawal_reference(text) is
  'Returns or atomically mints a 32-lowercase-hex withdrawal reference for an active 128-bit attempt with >=1 saved answer. Service_role only.';

create function public.preview_withdrawal(p_code text, p_session_digest text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_now          timestamptz := pg_catalog.clock_timestamp();
  v_validator_id text;
  v_batches      integer;
  v_answers      integer;
  v_ticket       text;
  v_ticket_hash  text;
  v_stored_hash  text;
  v_attempt      integer;
begin
  if p_session_digest is null
     or pg_catalog.length(
          pg_catalog.btrim(
            p_session_digest,
            U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
          )
        ) = 0
     or pg_catalog.char_length(p_session_digest) > 512 then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'preview_withdrawal', 'invalid');
    return null;
  end if;

  if p_code is null or p_code !~ '^[0-9a-f]{32}$' then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'preview_withdrawal', 'not_found');
    return null;
  end if;

  select wr.validator_id
    into v_validator_id
    from public.withdrawal_references wr
   where wr.reference_code = p_code;

  if v_validator_id is null then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'preview_withdrawal', 'not_found');
    return null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || v_validator_id, 0)
  );

  perform 1
     from public.validators v
     join public.withdrawal_references wr on wr.validator_id = v.id
    where v.id = v_validator_id
      and wr.reference_code = p_code
      for share of v;
  if not found then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'preview_withdrawal', 'not_found');
    return null;
  end if;

  select count(*)::integer
    into v_batches
    from public.validation_batches b
   where b.validator_id = v_validator_id;

  select count(*)::integer
    into v_answers
    from public.validations val
   where val.validator_id = v_validator_id;

  if v_answers <= 0 then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'preview_withdrawal', 'not_found');
    return null;
  end if;

  for v_attempt in 1..8 loop
    v_ticket := pg_catalog.encode(
      pg_catalog.sha256(
        (pg_catalog.gen_random_uuid()::text || ':' || pg_catalog.gen_random_uuid()::text || ':' || v_attempt::text)::pg_catalog.bytea
      ),
      'hex'
    );
    v_ticket_hash := pg_catalog.encode(pg_catalog.sha256(v_ticket::pg_catalog.bytea), 'hex');

    insert into public.withdrawal_tickets (
      ticket_hash,
      validator_id,
      session_digest,
      expected_batches,
      expected_answers,
      created_at,
      expires_at
    )
    values (
      v_ticket_hash,
      v_validator_id,
      p_session_digest,
      v_batches,
      v_answers,
      v_now,
      v_now + interval '5 minutes'
    )
    on conflict (ticket_hash) do nothing
    returning ticket_hash into v_stored_hash;

    if found then
      insert into public.withdrawal_audit_events (occurred_at, action, outcome)
      values (v_now, 'preview_withdrawal', 'found');

      return pg_catalog.jsonb_build_object(
        'ticket', v_ticket,
        'batches', v_batches,
        'answers', v_answers
      );
    end if;
  end loop;

  raise exception 'withdrawal_ticket_generation_failed';
end;
$fn$;

comment on function public.preview_withdrawal(text, text) is
  'Previews affected batches and answers for an exact 32-hex reference code and issues a short-lived single-use ticket bound to session digest and counts. Service_role only.';

create function public.confirm_withdrawal(p_ticket text, p_session_digest text)
returns text
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  v_now         timestamptz := pg_catalog.clock_timestamp();
  v_ticket_hash text;
  v_ticket      public.withdrawal_tickets%rowtype;
  v_batches     integer;
  v_answers     integer;
begin
  if p_ticket is null
     or p_ticket !~ '^[0-9a-f]{64}$'
     or p_session_digest is null
     or pg_catalog.length(
          pg_catalog.btrim(
            p_session_digest,
            U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
          )
        ) = 0
     or pg_catalog.char_length(p_session_digest) > 512 then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'invalid');
    return 'invalid';
  end if;

  v_ticket_hash := pg_catalog.encode(pg_catalog.sha256(p_ticket::pg_catalog.bytea), 'hex');

  select *
    into v_ticket
    from public.withdrawal_tickets wt
   where wt.ticket_hash = v_ticket_hash
     for update;

  if not found then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'invalid');
    return 'invalid';
  end if;

  if v_ticket.session_digest is distinct from p_session_digest then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'invalid');
    return 'invalid';
  end if;

  if v_ticket.consumed_at is not null then
    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'invalid');
    return 'invalid';
  end if;

  -- Serialize against concurrent saves, allocation, renewal, consent, and sibling confirmations.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sadino:attempt:' || v_ticket.validator_id, 0)
  );

  if v_ticket.expires_at <= v_now then
    update public.withdrawal_tickets
       set consumed_at = v_now
     where ticket_hash = v_ticket_hash;

    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'stale');
    return 'stale';
  end if;

  perform 1
     from public.validators v
    where v.id = v_ticket.validator_id
      for update;

  if not found then
    update public.withdrawal_tickets
       set consumed_at = v_now
     where ticket_hash = v_ticket_hash;

    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'stale');
    return 'stale';
  end if;

  select count(*)::integer
    into v_batches
    from public.validation_batches b
   where b.validator_id = v_ticket.validator_id;

  select count(*)::integer
    into v_answers
    from public.validations val
   where val.validator_id = v_ticket.validator_id;

  if v_batches <> v_ticket.expected_batches or v_answers <> v_ticket.expected_answers then
    update public.withdrawal_tickets
       set consumed_at = v_now
     where ticket_hash = v_ticket_hash;

    insert into public.withdrawal_audit_events (occurred_at, action, outcome)
    values (v_now, 'confirm_withdrawal', 'stale');
    return 'stale';
  end if;

  delete from public.withdrawal_references where validator_id = v_ticket.validator_id;
  delete from public.entry_reservations where validator_id = v_ticket.validator_id;
  delete from public.validations where validator_id = v_ticket.validator_id;
  delete from public.batch_entries
   where batch_id in (select id from public.validation_batches where validator_id = v_ticket.validator_id);
  delete from public.validation_batches where validator_id = v_ticket.validator_id;
  delete from public.validation_sessions where validator_id = v_ticket.validator_id;
  delete from public.validators where id = v_ticket.validator_id;

  update public.withdrawal_tickets
     set consumed_at = v_now
   where ticket_hash = v_ticket_hash;

  insert into public.withdrawal_audit_events (occurred_at, action, outcome)
  values (v_now, 'confirm_withdrawal', 'removed');

  return 'removed';
end;
$fn$;

comment on function public.confirm_withdrawal(text, text) is
  'Consumes a single-use unexpired session-bound preview ticket and atomically removes the target attempt, responses, batches, reservations, and reference code with a minimal audit event. Service_role only.';

revoke all on function public.withdrawal_reference(text),
  public.preview_withdrawal(text, text),
  public.confirm_withdrawal(text, text)
  from public, anon, authenticated;
grant execute on function public.withdrawal_reference(text),
  public.preview_withdrawal(text, text),
  public.confirm_withdrawal(text, text)
  to service_role;

notify pgrst, 'reload schema';
