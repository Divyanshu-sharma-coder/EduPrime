alter table public.payments
  add column if not exists idempotency_key uuid;

create unique index if not exists payments_user_idempotency_key_unique
  on public.payments (user_id, idempotency_key)
  where idempotency_key is not null;

create table public.razorpay_webhook_events (
  event_id text primary key check (length(event_id) between 1 and 255),
  event_type text not null,
  order_id text,
  payment_id text,
  processing_status text not null default 'processing'
    check (processing_status in ('processing', 'processed', 'ignored', 'failed')),
  attempt_count integer not null default 1 check (attempt_count > 0),
  last_error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

alter table public.razorpay_webhook_events enable row level security;
revoke all on public.razorpay_webhook_events from public, anon, authenticated;
grant select, insert, update on public.razorpay_webhook_events to service_role;

create or replace function public.reserve_razorpay_payment(
  p_user_id uuid,
  p_course_id uuid,
  p_idempotency_key uuid
)
returns table (
  outcome text,
  payment_id uuid,
  course_id uuid,
  amount numeric,
  gst numeric,
  currency text,
  status public.payment_status,
  razorpay_order_id text,
  is_new boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role;
  v_course_status public.course_status;
  v_price numeric(10, 2);
  v_existing public.payments%rowtype;
begin
  if p_user_id is null or p_course_id is null or p_idempotency_key is null then
    return query select 'invalid_request', null::uuid, null::uuid, null::numeric,
      null::numeric, null::text, null::public.payment_status, null::text, false;
    return;
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = p_user_id;

  if v_role is distinct from 'student'::public.user_role then
    return query select 'unauthorized', null::uuid, null::uuid, null::numeric,
      null::numeric, null::text, null::public.payment_status, null::text, false;
    return;
  end if;

  select p.* into v_existing
  from public.payments p
  where p.user_id = p_user_id
    and p.idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_existing.course_id <> p_course_id then
      return query select 'idempotency_conflict', null::uuid, null::uuid, null::numeric,
        null::numeric, null::text, null::public.payment_status, null::text, false;
      return;
    end if;
    if v_existing.status = 'failed' and v_existing.razorpay_order_id is null then
      update public.payments p
      set status = 'pending'
      where p.id = v_existing.id
      returning p.* into v_existing;
      return query select 'created', v_existing.id, v_existing.course_id, v_existing.amount,
        v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, true;
      return;
    end if;
    if v_existing.status = 'paid' then
      return query select 'already_paid', v_existing.id, v_existing.course_id, v_existing.amount,
        v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, false;
      return;
    end if;
    return query select 'existing', v_existing.id, v_existing.course_id, v_existing.amount,
      v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, false;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext(p_user_id::text), hashtext(p_course_id::text));

  select p.* into v_existing
  from public.payments p
  where p.user_id = p_user_id
    and p.idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_existing.course_id <> p_course_id then
      return query select 'idempotency_conflict', null::uuid, null::uuid, null::numeric,
        null::numeric, null::text, null::public.payment_status, null::text, false;
      return;
    end if;
    if v_existing.status = 'failed' and v_existing.razorpay_order_id is null then
      update public.payments p
      set status = 'pending'
      where p.id = v_existing.id
      returning p.* into v_existing;
      return query select 'created', v_existing.id, v_existing.course_id, v_existing.amount,
        v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, true;
      return;
    end if;
    if v_existing.status = 'paid' then
      return query select 'already_paid', v_existing.id, v_existing.course_id, v_existing.amount,
        v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, false;
      return;
    end if;
    return query select 'existing', v_existing.id, v_existing.course_id, v_existing.amount,
      v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, false;
    return;
  end if;

  select c.price, c.status into v_price, v_course_status
  from public.courses c
  where c.id = p_course_id
  for share;

  if not found or v_course_status <> 'published' then
    return query select 'course_unavailable', null::uuid, null::uuid, null::numeric,
      null::numeric, null::text, null::public.payment_status, null::text, false;
    return;
  end if;

  if v_price < 1 then
    return query select 'invalid_price', null::uuid, null::uuid, null::numeric,
      null::numeric, null::text, null::public.payment_status, null::text, false;
    return;
  end if;

  if exists (
    select 1
    from public.enrollments e
    where e.user_id = p_user_id
      and e.course_id = p_course_id
      and e.status = 'active'
      and (e.expires_at is null or e.expires_at > now())
  ) then
    return query select 'already_enrolled', null::uuid, p_course_id, null::numeric,
      null::numeric, 'INR'::text, null::public.payment_status, null::text, false;
    return;
  end if;

  if exists (
    select 1 from public.payments p
    where p.user_id = p_user_id
      and p.course_id = p_course_id
      and p.status = 'paid'
  ) then
    return query select 'already_paid', null::uuid, p_course_id, null::numeric,
      null::numeric, 'INR'::text, 'paid'::public.payment_status, null::text, false;
    return;
  end if;

  select p.* into v_existing
  from public.payments p
  where p.user_id = p_user_id
    and p.course_id = p_course_id
    and (
      p.status = 'pending'
      or (p.status = 'failed' and p.razorpay_order_id is not null)
    )
  order by p.created_at desc
  limit 1
  for update;

  if found then
    return query select 'existing', v_existing.id, v_existing.course_id, v_existing.amount,
      v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, false;
    return;
  end if;

  begin
    insert into public.payments (user_id, course_id, amount, gst, currency, status, idempotency_key)
    values (p_user_id, p_course_id, v_price, 0, 'INR', 'pending', p_idempotency_key)
    returning * into v_existing;
  exception when unique_violation then
    select p.* into v_existing
    from public.payments p
    where p.user_id = p_user_id
      and p.idempotency_key = p_idempotency_key
    for update;

    if found then
      if v_existing.course_id <> p_course_id then
        return query select 'idempotency_conflict', null::uuid, null::uuid, null::numeric,
          null::numeric, null::text, null::public.payment_status, null::text, false;
        return;
      end if;
      return query select 'existing', v_existing.id, v_existing.course_id, v_existing.amount,
        v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, false;
      return;
    end if;
    raise;
  end;

  return query select 'created', v_existing.id, v_existing.course_id, v_existing.amount,
    v_existing.gst, v_existing.currency, v_existing.status, v_existing.razorpay_order_id, true;
end;
$$;

create or replace function public.attach_razorpay_order(
  p_payment_id uuid,
  p_order_id text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  if p_payment_id is null or p_order_id is null or length(p_order_id) > 100 then
    return false;
  end if;

  select p.* into v_payment
  from public.payments p
  where p.id = p_payment_id
  for update;

  if not found or v_payment.status <> 'pending' then
    return false;
  end if;

  if v_payment.razorpay_order_id is not null then
    return v_payment.razorpay_order_id = p_order_id;
  end if;

  update public.payments
  set razorpay_order_id = p_order_id
  where id = p_payment_id;

  return true;
exception when unique_violation then
  return false;
end;
$$;

create or replace function public.fail_razorpay_order_creation(p_payment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.payments
  set status = 'failed'
  where id = p_payment_id
    and status = 'pending'
    and razorpay_order_id is null;
  return found;
end;
$$;

create or replace function public.finalize_razorpay_payment(
  p_order_id text,
  p_payment_id text,
  p_amount_subunits bigint,
  p_currency text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  if p_order_id is null or p_payment_id is null or p_amount_subunits is null or p_currency is null then
    return 'invalid_payment';
  end if;

  select p.* into v_payment
  from public.payments p
  where p.razorpay_order_id = p_order_id
  for update;

  if not found then
    return 'unknown_order';
  end if;
  if p_amount_subunits <> round((v_payment.amount + v_payment.gst) * 100)::bigint
    or p_currency <> v_payment.currency then
    return 'amount_or_currency_mismatch';
  end if;
  if v_payment.status = 'refunded' then
    return 'refunded';
  end if;
  if v_payment.status = 'paid' then
    if v_payment.razorpay_payment_id = p_payment_id then
      insert into public.enrollments (user_id, course_id, status, expires_at)
      values (v_payment.user_id, v_payment.course_id, 'active', null)
      on conflict (user_id, course_id) do update
        set status = 'active', expires_at = null;
      return 'already_paid';
    end if;
    return 'different_payment_already_recorded';
  end if;

  if exists (
    select 1 from public.payments p
    where p.razorpay_payment_id = p_payment_id and p.id <> v_payment.id
  ) then
    return 'payment_id_already_used';
  end if;

  update public.payments
  set status = 'paid',
      razorpay_payment_id = p_payment_id,
      verified_at = now()
  where id = v_payment.id
    and status in ('pending', 'failed');

  if not found then
    return 'invalid_state';
  end if;

  insert into public.enrollments (user_id, course_id, status, expires_at)
  values (v_payment.user_id, v_payment.course_id, 'active', null)
  on conflict (user_id, course_id) do update
    set status = 'active', expires_at = null;

  return 'captured';
exception when unique_violation then
  return 'payment_id_already_used';
end;
$$;

create or replace function public.fail_razorpay_payment(
  p_order_id text,
  p_amount_subunits bigint,
  p_currency text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  select p.* into v_payment
  from public.payments p
  where p.razorpay_order_id = p_order_id
  for update;

  if not found then
    return 'unknown_order';
  end if;
  if p_amount_subunits <> round((v_payment.amount + v_payment.gst) * 100)::bigint
    or p_currency <> v_payment.currency then
    return 'amount_or_currency_mismatch';
  end if;
  if v_payment.status = 'paid' then
    return 'already_paid';
  end if;
  if v_payment.status = 'refunded' then
    return 'refunded';
  end if;
  if v_payment.status <> 'failed' then
    update public.payments set status = 'failed' where id = v_payment.id;
  end if;
  return 'failed';
end;
$$;

create or replace function public.process_razorpay_webhook_event(
  p_event_id text,
  p_event_type text,
  p_order_id text,
  p_payment_id text,
  p_payment_status text,
  p_amount_subunits bigint,
  p_currency text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.razorpay_webhook_events%rowtype;
  v_payment public.payments%rowtype;
  v_outcome text;
  v_inserted integer;
begin
  if p_event_id is null or length(p_event_id) < 1 or length(p_event_id) > 255
    or p_event_type is null or length(p_event_type) < 1 then
    return 'invalid_event';
  end if;

  insert into public.razorpay_webhook_events
    (event_id, event_type, order_id, payment_id, processing_status, attempt_count)
  values (p_event_id, p_event_type, p_order_id, p_payment_id, 'processing', 1)
  on conflict (event_id) do nothing;
  get diagnostics v_inserted = row_count;

  select e.* into v_event
  from public.razorpay_webhook_events e
  where e.event_id = p_event_id
  for update;

  if v_event.event_type <> p_event_type
    or v_event.order_id is distinct from p_order_id
    or v_event.payment_id is distinct from p_payment_id then
    return 'event_id_conflict';
  end if;

  if v_inserted = 0 and v_event.processing_status in ('processed', 'ignored') then
    return 'duplicate';
  end if;

  if v_inserted = 0 then
    update public.razorpay_webhook_events
    set processing_status = 'processing',
        attempt_count = attempt_count + 1,
        last_error = null
    where event_id = p_event_id;
  end if;

  if p_event_type not in ('payment.captured', 'payment.failed', 'payment.authorized') then
    update public.razorpay_webhook_events
    set processing_status = 'ignored', processed_at = now(), last_error = null
    where event_id = p_event_id;
    return 'ignored';
  end if;

  if p_order_id is null or p_payment_id is null or p_payment_status is null
    or p_amount_subunits is null or p_currency is null then
    v_outcome := 'invalid_payment_payload';
  elsif p_event_type = 'payment.captured' and p_payment_status <> 'captured' then
    v_outcome := 'payment_status_mismatch';
  elsif p_event_type = 'payment.failed' and p_payment_status <> 'failed' then
    v_outcome := 'payment_status_mismatch';
  elsif p_event_type = 'payment.authorized' and p_payment_status <> 'authorized' then
    v_outcome := 'payment_status_mismatch';
  elsif p_event_type = 'payment.captured' then
    v_outcome := public.finalize_razorpay_payment(
      p_order_id, p_payment_id, p_amount_subunits, p_currency
    );
  elsif p_event_type = 'payment.failed' then
    v_outcome := public.fail_razorpay_payment(
      p_order_id, p_amount_subunits, p_currency
    );
  else
    select p.* into v_payment
    from public.payments p
    where p.razorpay_order_id = p_order_id
    for update;
    if not found then
      v_outcome := 'unknown_order';
    elsif p_amount_subunits <> round((v_payment.amount + v_payment.gst) * 100)::bigint
      or p_currency <> v_payment.currency then
      v_outcome := 'amount_or_currency_mismatch';
    else
      v_outcome := 'authorized';
    end if;
  end if;

  if v_outcome in ('captured', 'already_paid', 'failed', 'authorized') then
    update public.razorpay_webhook_events
    set processing_status = 'processed', processed_at = now(), last_error = null
    where event_id = p_event_id;
  else
    update public.razorpay_webhook_events
    set processing_status = 'failed', last_error = left(v_outcome, 500)
    where event_id = p_event_id;
  end if;

  return v_outcome;
end;
$$;

create or replace function public.record_razorpay_webhook_failure(
  p_event_id text,
  p_event_type text,
  p_order_id text,
  p_payment_id text,
  p_error text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_event_id is null or length(p_event_id) < 1 or length(p_event_id) > 255 then
    return;
  end if;

  insert into public.razorpay_webhook_events
    (event_id, event_type, order_id, payment_id, processing_status, attempt_count, last_error)
  values (
    p_event_id,
    left(coalesce(p_event_type, 'unknown'), 100),
    p_order_id,
    p_payment_id,
    'failed',
    1,
    left(coalesce(p_error, 'Webhook processing failed'), 500)
  )
  on conflict (event_id) do update
    set attempt_count = public.razorpay_webhook_events.attempt_count + 1,
        last_error = left(coalesce(p_error, 'Webhook processing failed'), 500)
    where public.razorpay_webhook_events.processing_status not in ('processed', 'ignored');
end;
$$;

revoke all on function public.reserve_razorpay_payment(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.attach_razorpay_order(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_razorpay_order_creation(uuid) from public, anon, authenticated;
revoke all on function public.finalize_razorpay_payment(text, text, bigint, text) from public, anon, authenticated;
revoke all on function public.fail_razorpay_payment(text, bigint, text) from public, anon, authenticated;
revoke all on function public.process_razorpay_webhook_event(text, text, text, text, text, bigint, text) from public, anon, authenticated;
revoke all on function public.record_razorpay_webhook_failure(text, text, text, text, text) from public, anon, authenticated;

grant execute on function public.reserve_razorpay_payment(uuid, uuid, uuid) to service_role;
grant execute on function public.attach_razorpay_order(uuid, text) to service_role;
grant execute on function public.fail_razorpay_order_creation(uuid) to service_role;
grant execute on function public.finalize_razorpay_payment(text, text, bigint, text) to service_role;
grant execute on function public.fail_razorpay_payment(text, bigint, text) to service_role;
grant execute on function public.process_razorpay_webhook_event(text, text, text, text, text, bigint, text) to service_role;
grant execute on function public.record_razorpay_webhook_failure(text, text, text, text, text) to service_role;
