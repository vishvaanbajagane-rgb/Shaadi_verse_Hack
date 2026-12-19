-- Expose public schema tables to Supabase Data API (PostgREST) while enforcing RLS
grant usage on schema public to anon, authenticated;

-- Publicly readable tables (RLS allows SELECT for all; admin policies control writes)
grant select on public.tables to anon, authenticated;
grant update on public.tables to authenticated;

grant select on public.seats to anon, authenticated;

grant select on public.temperature_zones to anon, authenticated;
grant insert, update, delete on public.temperature_zones to authenticated;

grant select on public.hall_table_config to anon, authenticated;
grant insert, update, delete on public.hall_table_config to authenticated;

grant select on public.venue_operations to anon, authenticated;
grant insert, update, delete on public.venue_operations to authenticated;

-- Admin-managed tables (RLS restricts all access to public.is_admin())
grant select, insert, update, delete on public.bookings to authenticated;
grant select, insert, update, delete on public.booking_preferences to authenticated;
grant select, insert, update, delete on public.individual_guests to authenticated;
grant select, insert, update, delete on public.family_constraints to authenticated;
grant select, insert, update, delete on public.exchange_requests to authenticated;
grant select on public.exchange_history to authenticated;
grant select, insert, update, delete on public.seating_proposals to authenticated;
grant select on public.audit_history to authenticated;
grant select on public.whatsapp_notifications to authenticated;

-- Allow signed-in users to check their own admin membership row
drop policy if exists admins_self_select on public.admins;
create policy admins_self_select on public.admins
  for select to authenticated
  using ((select auth.uid()) = user_id);
grant select on public.admins to authenticated;

-- Tighten function execution privileges
revoke all on function public.audit_seating_configuration() from public, anon, authenticated;
revoke execute on function public.store_seating_proposal(jsonb) from public, anon;
revoke execute on function public.review_seating_proposal(uuid, boolean) from public, anon;
