-- Enforce up to TWO authorized administrators with transaction-level concurrency serialization:
--   1. btechaids2511307@smvec.ac.in
--   2. roshanroshan6195@gmail.com
-- Preserves public.admins(user_id primary key), existing records, and all RLS policies.

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public, auth, pg_temp
as $$
  select exists (
    select 1
    from public.admins a
    join auth.users u on u.id = a.user_id
    where a.user_id = auth.uid()
      and lower(u.email) in (
        'btechaids2511307@smvec.ac.in',
        'roshanroshan6195@gmail.com'
      )
  );
$$;

grant execute on function public.is_admin() to anon, authenticated;

create or replace function public.enforce_two_authorized_admins()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  user_email text;
  other_admin_count integer;
begin
  -- Serialize concurrent INSERT/UPDATE operations on public.admins
  perform pg_advisory_xact_lock(741852963);

  select email into user_email
  from auth.users
  where id = new.user_id;

  if not found then
    raise exception 'User % does not exist in auth.users', new.user_id;
  end if;

  if lower(coalesce(user_email, '')) not in (
    'btechaids2511307@smvec.ac.in',
    'roshanroshan6195@gmail.com'
  ) then
    raise exception 'Only the two authorized administrator emails may be added to public.admins';
  end if;

  select count(*) into other_admin_count
  from public.admins
  where user_id <> new.user_id;

  if other_admin_count >= 2 then
    raise exception 'A maximum of two administrator accounts is permitted';
  end if;

  return new;
end
$$;

drop trigger if exists trg_enforce_two_authorized_admins on public.admins;
create trigger trg_enforce_two_authorized_admins
  before insert or update on public.admins
  for each row execute function public.enforce_two_authorized_admins();

-- Remove legacy single-admin trigger/function only after replacement trigger is active
drop trigger if exists trg_enforce_single_authorized_admin on public.admins;
drop function if exists public.enforce_single_authorized_admin();

-- Preserve RLS self-select and restrict mutations on public.admins
alter table public.admins enable row level security;
drop policy if exists admins_self_select on public.admins;
create policy admins_self_select on public.admins
  for select to authenticated
  using ((select auth.uid()) = user_id);

grant select on public.admins to authenticated;
revoke insert, update, delete on public.admins from public, anon, authenticated;
revoke all on function public.enforce_two_authorized_admins() from public, anon, authenticated;
