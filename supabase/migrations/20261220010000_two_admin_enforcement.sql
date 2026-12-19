-- Enforce up to TWO authorized administrators on the server side:
--   1. btechaids2511307@smvec.ac.in
--   2. roshanroshan6195@gmail.com
-- Preserves existing public.admins records, RLS protections, and primary key uniqueness.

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
  select email into user_email from auth.users where id = new.user_id;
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

drop trigger if exists trg_enforce_single_authorized_admin on public.admins;
drop trigger if exists trg_enforce_two_authorized_admins on public.admins;
create trigger trg_enforce_two_authorized_admins
  before insert or update on public.admins
  for each row execute function public.enforce_two_authorized_admins();

drop function if exists public.enforce_single_authorized_admin();

revoke insert, update, delete on public.admins from public, anon, authenticated;
revoke all on function public.enforce_two_authorized_admins() from public, anon, authenticated;
