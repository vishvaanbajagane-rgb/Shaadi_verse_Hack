-- Enforce exactly ONE authorized administrator (btechaids2511307@smvec.ac.in) on the server side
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
      and lower(u.email) = 'btechaids2511307@smvec.ac.in'
  );
$$;

create or replace function public.enforce_single_authorized_admin()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  user_email text;
begin
  select email into user_email from auth.users where id = new.user_id;
  if lower(coalesce(user_email, '')) <> 'btechaids2511307@smvec.ac.in' then
    raise exception 'Only the authorized owner email may be added to public.admins';
  end if;
  if exists (select 1 from public.admins where user_id <> new.user_id) then
    raise exception 'Only one administrator account is permitted';
  end if;
  return new;
end
$$;

drop trigger if exists trg_enforce_single_authorized_admin on public.admins;
create trigger trg_enforce_single_authorized_admin
  before insert or update on public.admins
  for each row execute function public.enforce_single_authorized_admin();

revoke insert, update, delete on public.admins from public, anon, authenticated;
revoke all on function public.enforce_single_authorized_admin() from public, anon, authenticated;
