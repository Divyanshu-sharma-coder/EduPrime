create table public.finance_memberships (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  added_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

alter table public.finance_memberships enable row level security;

create policy "users and admins read finance memberships"
on public.finance_memberships for select to authenticated
using (user_id = (select auth.uid()) or public.is_admin());

create or replace function public.add_finance_member(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  target_role public.user_role;
  inserted_count integer;
begin
  if not public.is_admin() then
    raise exception 'Only admins and developers can manage Finance membership';
  end if;

  select role into target_role
  from public.profiles
  where id = target_user_id;

  if target_role is null then
    raise exception 'Target profile does not exist';
  end if;
  if target_role <> 'student' then
    raise exception 'Only student accounts can be assigned Finance membership';
  end if;

  insert into public.finance_memberships (user_id, added_by)
  values (target_user_id, (select auth.uid()))
  on conflict (user_id) do nothing;
  get diagnostics inserted_count = row_count;

  if inserted_count = 0 then
    return false;
  end if;

  insert into public.platform_activity (actor_id, action, target_user_id, details)
  values (
    (select auth.uid()),
    'finance_member_added',
    target_user_id,
    jsonb_build_object('department', 'finance')
  );

  return true;
end;
$$;

create or replace function public.remove_finance_member(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_count integer;
begin
  if not public.is_admin() then
    raise exception 'Only admins and developers can manage Finance membership';
  end if;

  delete from public.finance_memberships
  where user_id = target_user_id;
  get diagnostics removed_count = row_count;

  if removed_count = 0 then
    return false;
  end if;

  insert into public.platform_activity (actor_id, action, target_user_id, details)
  values (
    (select auth.uid()),
    'finance_member_removed',
    target_user_id,
    jsonb_build_object('department', 'finance')
  );

  return true;
end;
$$;

revoke all on function public.add_finance_member(uuid) from public;
revoke all on function public.remove_finance_member(uuid) from public;
grant execute on function public.add_finance_member(uuid) to authenticated;
grant execute on function public.remove_finance_member(uuid) to authenticated;

alter table public.payments
  add column if not exists currency text not null default 'INR',
  add column if not exists razorpay_payment_id text,
  add column if not exists refund_status text not null default 'not_requested',
  add column if not exists verified_at timestamptz,
  add column if not exists updated_at timestamptz not null default now(),
  add constraint payments_currency_valid check (currency ~ '^[A-Z]{3}$'),
  add constraint payments_refund_status_valid check (
    refund_status in ('not_requested', 'pending', 'processed', 'failed')
  );

create unique index if not exists payments_razorpay_payment_id_unique
  on public.payments (razorpay_payment_id)
  where razorpay_payment_id is not null;

drop trigger if exists payments_set_updated_at on public.payments;
create trigger payments_set_updated_at
before update on public.payments
for each row execute function public.set_updated_at();

drop policy if exists "users read own payments" on public.payments;
create policy "students and admins read authorized payments"
on public.payments for select to authenticated
using (
  public.is_admin()
  or (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'student'
    )
  )
);
