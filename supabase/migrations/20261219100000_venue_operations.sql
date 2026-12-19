create table if not exists public.venue_operations (
  id integer primary key check (id = 1),
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.venue_operations enable row level security;

drop policy if exists venue_operations_read on public.venue_operations;
create policy venue_operations_read on public.venue_operations
  for select using (true);

drop policy if exists venue_operations_admin on public.venue_operations;
create policy venue_operations_admin on public.venue_operations
  for all using (public.is_admin()) with check (public.is_admin());
