begin;

alter table public.tables drop constraint if exists tables_id_check;
alter table public.tables add constraint tables_id_check check (id between 1 and 50);
insert into public.tables (id)
select generate_series(41,50)
on conflict (id) do nothing;

create table if not exists public.temperature_zones (
  id text primary key check (id in ('stage', 'middle', 'last')),
  label text not null,
  temperature_c numeric(4,1) not null,
  warning_threshold_c numeric(4,1) not null default 30,
  source text not null default 'manual' check (source in ('manual', 'sensor')),
  updated_at timestamptz not null default now()
);

insert into public.temperature_zones (id, label, temperature_c, warning_threshold_c)
values ('stage', 'Stage region', 24, 30),
       ('middle', 'Middle region', 31, 30),
       ('last', 'Last region', 20, 30)
on conflict (id) do nothing;

create table if not exists public.hall_table_config (
  table_id integer primary key references public.tables(id) on delete cascade,
  zone_id text not null references public.temperature_zones(id),
  glb_object_name text,
  glb_seat_objects jsonb not null default '{}'::jsonb check (jsonb_typeof(glb_seat_objects) = 'object'),
  accessible_seat_numbers integer[] not null default '{}',
  step_free_route boolean not null default false,
  circulation_clearance_cm integer not null default 0 check (circulation_clearance_cm >= 0),
  sheltered boolean not null default false,
  draft_exposed boolean not null default false,
  distance_from_entry integer not null default 0 check (distance_from_entry >= 0),
  route_description text,
  updated_at timestamptz not null default now(),
  check (cardinality(accessible_seat_numbers) <= 8),
  check (accessible_seat_numbers <@ array[1,2,3,4,5,6,7,8]::integer[])
);

insert into public.hall_table_config (table_id, zone_id)
select id,
       case when id <= 8 then 'stage'
            when id <= 32 then 'middle'
            else 'last'
       end
from public.tables
on conflict (table_id) do nothing;

create table if not exists public.booking_preferences (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  grandparents_seating boolean not null default false,
  wheelchair_required boolean not null default false,
  temperature_preference text not null default 'none'
    check (temperature_preference in ('none', 'cooler', 'neutral', 'warmer')),
  family_grouping text not null default 'together'
    check (family_grouping in ('together', 'flexible')),
  additional_requirements text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.booking_preferences (booking_id)
select id from public.bookings
on conflict (booking_id) do nothing;

create table if not exists public.individual_guests (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  ordinal integer not null check (ordinal between 1 and 50),
  display_name text not null check (length(trim(display_name)) between 1 and 120),
  pass_token uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now(),
  unique (booking_id, ordinal)
);

alter table public.seats add column if not exists guest_id uuid;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'seats_guest_id_fkey'
      and conrelid = 'public.seats'::regclass
  ) then
    alter table public.seats add constraint seats_guest_id_fkey
      foreign key (guest_id) references public.individual_guests(id) on delete set null;
  end if;
end
$$;
create unique index if not exists seats_guest_id_unique on public.seats(guest_id) where guest_id is not null;

insert into public.individual_guests (booking_id, ordinal, display_name)
select booking_id,
       row_number() over (partition by booking_id order by table_id, seat)::integer,
       'Guest ' || row_number() over (partition by booking_id order by table_id, seat)::text
from public.seats
where guest_id is null;

with ranked_seats as (
  select table_id, seat, booking_id,
         row_number() over (partition by booking_id order by table_id, seat)::integer as ordinal
  from public.seats
  where guest_id is null
)
update public.seats s set guest_id = g.id
from ranked_seats r
join public.individual_guests g on g.booking_id = r.booking_id and g.ordinal = r.ordinal
where s.table_id = r.table_id and s.seat = r.seat and s.booking_id = r.booking_id;

create table if not exists public.family_constraints (
  id uuid primary key default gen_random_uuid(),
  constraint_type text not null check (constraint_type in (
    'separate_families', 'separate_guests', 'prefer_together', 'grandparent_priority', 'draught_avoidance'
  )),
  family_a text not null check (nullif(trim(family_a), '') is not null),
  family_b text,
  enabled boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now(),
  check (constraint_type not in ('separate_families', 'separate_guests') or nullif(trim(family_b), '') is not null)
);

create table if not exists public.exchange_requests (
  id uuid primary key default gen_random_uuid(),
  requester_booking_id uuid not null references public.bookings(id) on delete cascade,
  target_booking_id uuid not null references public.bookings(id) on delete cascade,
  requester_table_id integer not null references public.tables(id),
  target_table_id integer not null references public.tables(id),
  suggested_tables integer[] not null default '{}',
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (requester_booking_id <> target_booking_id)
);
create unique index if not exists one_pending_exchange_per_pair
  on public.exchange_requests (requester_booking_id, target_booking_id) where status = 'pending';
create unique index if not exists one_pending_exchange_per_family_pair
  on public.exchange_requests (
    least(requester_booking_id, target_booking_id),
    greatest(requester_booking_id, target_booking_id)
  ) where status = 'pending';

create table if not exists public.exchange_history (
  id uuid primary key default gen_random_uuid(),
  exchange_request_id uuid not null references public.exchange_requests(id),
  requester_booking_id uuid not null references public.bookings(id),
  target_booking_id uuid not null references public.bookings(id),
  requester_old_table integer not null,
  target_old_table integer not null,
  requester_new_table integer not null,
  target_new_table integer not null,
  completed_at timestamptz not null default now()
);

create table if not exists public.seating_proposals (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id),
  proposal jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'stale')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);

create table if not exists public.audit_history (
  id bigint generated always as identity primary key,
  actor_id uuid,
  action text not null,
  booking_id uuid references public.bookings(id) on delete set null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

alter table public.temperature_zones enable row level security;
alter table public.hall_table_config enable row level security;
alter table public.booking_preferences enable row level security;
alter table public.individual_guests enable row level security;
alter table public.family_constraints enable row level security;
alter table public.exchange_requests enable row level security;
alter table public.exchange_history enable row level security;
alter table public.seating_proposals enable row level security;
alter table public.audit_history enable row level security;

drop policy if exists temperature_zones_read on public.temperature_zones;
create policy temperature_zones_read on public.temperature_zones for select using (true);
drop policy if exists temperature_zones_admin on public.temperature_zones;
create policy temperature_zones_admin on public.temperature_zones for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists hall_table_config_read on public.hall_table_config;
create policy hall_table_config_read on public.hall_table_config for select using (true);
drop policy if exists hall_table_config_admin on public.hall_table_config;
create policy hall_table_config_admin on public.hall_table_config for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists booking_preferences_admin on public.booking_preferences;
create policy booking_preferences_admin on public.booking_preferences for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists individual_guests_admin on public.individual_guests;
create policy individual_guests_admin on public.individual_guests for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists family_constraints_admin on public.family_constraints;
create policy family_constraints_admin on public.family_constraints for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists exchange_requests_admin on public.exchange_requests;
create policy exchange_requests_admin on public.exchange_requests for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists exchange_history_admin on public.exchange_history;
create policy exchange_history_admin on public.exchange_history for select using (public.is_admin());
drop policy if exists seating_proposals_admin on public.seating_proposals;
create policy seating_proposals_admin on public.seating_proposals for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists audit_history_admin on public.audit_history;
create policy audit_history_admin on public.audit_history for select using (public.is_admin());

drop function if exists public.save_booking(text, text, text, text, integer[], uuid);
create function public.save_booking(
  p_family text,
  p_rep text,
  p_phone text,
  p_side text,
  p_seats integer[],
  p_id uuid default null,
  p_guest_names text[] default '{}',
  p_preferences jsonb default '{}',
  p_move_consent boolean default false
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  b public.bookings;
  seat_code integer;
  table_row public.tables;
  sorted_seats integer[];
  current_seats integer[];
  guest_row public.individual_guests;
  guest_name text;
  guest_index integer := 0;
  other_guest_index integer;
  requested_wheelchair boolean := false;
begin
  if p_id is not null and not public.is_admin() then
    raise exception 'Admin only';
  end if;
  if nullif(trim(p_family), '') is null or nullif(trim(p_rep), '') is null or p_side is null
     or coalesce(p_phone, '') !~ '^[+0-9 ()-]{7,20}$'
     or p_side not in ('Bride', 'Groom') then
    raise exception 'Enter family name, representative, valid phone number, and side';
  end if;
  if coalesce(cardinality(p_seats), 0) not between 1 and 50 then
    raise exception 'Choose 1 to 50 seats';
  end if;
  if (select count(distinct x) from unnest(p_seats) x) <> cardinality(p_seats) then
    raise exception 'Duplicate seats are not allowed';
  end if;
  select array_agg(x order by x) into sorted_seats from unnest(p_seats) x;
  if exists (select 1 from unnest(sorted_seats) x where x / 100 not between 1 and 50 or x % 100 not between 1 and 8) then
    raise exception 'One or more selected seats are invalid';
  end if;
  if cardinality(coalesce(p_guest_names, '{}')) not in (0, cardinality(sorted_seats)) then
    raise exception 'Provide one guest name for each selected seat';
  end if;

  if p_id is not null then
    perform 1 from public.bookings where id = p_id for update;
    if not found then raise exception 'Booking not found'; end if;
  end if;
  perform 1 from public.tables
    where id in (select x / 100 from unnest(sorted_seats) x)
    order by id for update;

  if exists (
    select 1
    from public.family_constraints rule
    join public.seats existing_seat on existing_seat.table_id in (
      select x / 100 from unnest(sorted_seats) x
    )
    join public.individual_guests existing_guest on existing_guest.id = existing_seat.guest_id
    join public.bookings existing_booking on existing_booking.id = existing_seat.booking_id
    where rule.enabled and rule.constraint_type = 'separate_families'
      and (p_id is null or existing_booking.id <> p_id)
      and (
        (lower(trim(rule.family_a)) = lower(trim(p_family)) and lower(trim(rule.family_b)) = lower(trim(existing_booking.family)))
        or (lower(trim(rule.family_b)) = lower(trim(p_family)) and lower(trim(rule.family_a)) = lower(trim(existing_booking.family)))
      )
  ) then
    raise exception 'This family must be seated separately from a configured family';
  end if;

  if exists (select 1 from public.family_constraints where enabled and constraint_type = 'separate_guests')
     and cardinality(coalesce(p_guest_names, '{}')) = 0 then
    raise exception 'Guest names are required while individual separation rules are configured';
  end if;
  if cardinality(coalesce(p_guest_names, '{}')) > 0 then
    for guest_index in 1..cardinality(p_guest_names) loop
      for other_guest_index in guest_index + 1..cardinality(p_guest_names) loop
        if sorted_seats[guest_index] / 100 = sorted_seats[other_guest_index] / 100
           and exists (
             select 1 from public.family_constraints rule
             where rule.enabled and rule.constraint_type = 'separate_guests'
               and (
                 (lower(trim(rule.family_a)) = lower(trim(p_guest_names[guest_index])) and lower(trim(rule.family_b)) = lower(trim(p_guest_names[other_guest_index])))
                 or (lower(trim(rule.family_b)) = lower(trim(p_guest_names[guest_index])) and lower(trim(rule.family_a)) = lower(trim(p_guest_names[other_guest_index])))
               )
           ) then
          raise exception 'The configured guests must not share a table';
        end if;
      end loop;
      if exists (
        select 1
        from public.family_constraints rule
        join public.seats existing_seat on existing_seat.table_id = sorted_seats[guest_index] / 100
        join public.individual_guests existing_guest on existing_guest.id = existing_seat.guest_id
        where rule.enabled and rule.constraint_type = 'separate_guests'
          and (p_id is null or existing_seat.booking_id <> p_id)
          and (
            (lower(trim(rule.family_a)) = lower(trim(p_guest_names[guest_index])) and lower(trim(rule.family_b)) = lower(trim(existing_guest.display_name)))
            or (lower(trim(rule.family_b)) = lower(trim(p_guest_names[guest_index])) and lower(trim(rule.family_a)) = lower(trim(existing_guest.display_name)))
          )
      ) then
        raise exception 'A configured pair of guests cannot share a table';
      end if;
    end loop;
  end if;

  if p_id is not null then
    select array_agg(table_id * 100 + seat order by table_id, seat)
      into current_seats from public.seats where booking_id = p_id;
    if current_seats is null then raise exception 'Booking not found'; end if;
    if current_seats is distinct from sorted_seats and not p_move_consent then
      raise exception 'Moving a confirmed booking requires family consent';
    end if;
    update public.bookings
      set family = trim(p_family), rep = trim(p_rep), phone = p_phone, side = p_side
      where id = p_id returning * into b;
    if not found then raise exception 'Booking not found'; end if;
    delete from public.seats where booking_id = p_id;
    delete from public.individual_guests where booking_id = p_id;
  else
    insert into public.bookings (family, rep, phone, side)
      values (trim(p_family), trim(p_rep), p_phone, p_side) returning * into b;
  end if;

  requested_wheelchair := coalesce((p_preferences ->> 'wheelchair_required')::boolean, false);
  if requested_wheelchair and not exists (
    select 1
    from unnest(sorted_seats) x
    join public.hall_table_config c on c.table_id = x / 100
    where c.step_free_route
      and c.circulation_clearance_cm >= 90
      and x % 100 = any(c.accessible_seat_numbers)
  ) then
    raise exception 'Wheelchair seating requires a configured accessible seat, a step-free route, and at least 90 cm circulation clearance';
  end if;
  foreach seat_code in array sorted_seats loop
    select * into table_row from public.tables where id = seat_code / 100;
    if not found then raise exception 'Unknown table'; end if;
    if (p_side = 'Bride') <> (table_row.id <= 25) then
      raise exception 'Table % is not on the % side', table_row.id, p_side;
    end if;
    if table_row.locked and not public.is_admin()
       and lower(coalesce(table_row.locked_for, '')) <> lower(trim(p_family)) then
      raise exception 'Table % is locked', table_row.id;
    end if;
    insert into public.seats (table_id, seat, booking_id)
      values (table_row.id, seat_code % 100, b.id);
  end loop;

  insert into public.booking_preferences (
    booking_id, grandparents_seating, wheelchair_required, temperature_preference,
    family_grouping, additional_requirements, updated_at
  ) values (
    b.id,
    coalesce((p_preferences ->> 'grandparents_seating')::boolean, false),
    requested_wheelchair,
    coalesce(p_preferences ->> 'temperature_preference', 'none'),
    coalesce(p_preferences ->> 'family_grouping', 'together'),
    left(coalesce(p_preferences ->> 'additional_requirements', ''), 1000),
    now()
  )
  on conflict (booking_id) do update set
    grandparents_seating = excluded.grandparents_seating,
    wheelchair_required = excluded.wheelchair_required,
    temperature_preference = excluded.temperature_preference,
    family_grouping = excluded.family_grouping,
    additional_requirements = excluded.additional_requirements,
    updated_at = now();

  for guest_index in 1..cardinality(sorted_seats) loop
    guest_name := case
      when cardinality(coalesce(p_guest_names, '{}')) = 0 then 'Guest ' || guest_index
      else trim(p_guest_names[guest_index])
    end;
    if nullif(guest_name, '') is null then raise exception 'Guest names cannot be empty'; end if;
    insert into public.individual_guests (booking_id, ordinal, display_name)
      values (b.id, guest_index, left(guest_name, 120)) returning * into guest_row;
    update public.seats set guest_id = guest_row.id
      where booking_id = b.id
        and table_id * 100 + seat = sorted_seats[guest_index];
  end loop;

  insert into public.audit_history (actor_id, action, booking_id, details)
    values (auth.uid(), case when p_id is null then 'booking_created' else 'booking_updated' end,
      b.id, jsonb_build_object(
        'seat_count', cardinality(sorted_seats),
        'previous_seats', coalesce(to_jsonb(current_seats), '[]'::jsonb),
        'seat_codes', to_jsonb(sorted_seats),
        'family_move_consent', p_move_consent
      ));

  return row_to_json(b);
exception
  when unique_violation then
    raise exception 'A seat was just taken. Please choose another.';
end
$$;
grant execute on function public.save_booking(text, text, text, text, integer[], uuid, text[], jsonb, boolean) to anon, authenticated;

create or replace function public.lookup_table_family(p_booking_code text, p_phone text, p_table_id integer)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare requester_id uuid;
begin
  select id into requester_id from public.bookings
    where upper(code) = upper(trim(p_booking_code))
      and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if requester_id is null then raise exception 'Booking code or phone number did not match'; end if;
  return (
    select jsonb_build_object(
    'table_id', p_table_id,
    'families', jsonb_agg(distinct b.family),
    'side', min(b.side),
    'shared_by_multiple_families', count(distinct b.id) > 1,
    'guest_count', count(s.seat)
  )
  from public.seats s join public.bookings b on b.id = s.booking_id
  where s.table_id = p_table_id and b.id <> requester_id
  group by s.table_id
  );
end
$$;
grant execute on function public.lookup_table_family(text, text, integer) to anon, authenticated;

create or replace function public.get_booking_passes(p_code text, p_phone text)
returns setof jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  return query
  select jsonb_build_object(
    'guest_name', g.display_name,
    'pass_token', g.pass_token,
    'table_id', s.table_id,
    'seat', s.seat,
    'seat_label', 'T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0')
  )
  from public.bookings b
  join public.individual_guests g on g.booking_id = b.id
  join public.seats s on s.guest_id = g.id
  where upper(b.code) = upper(trim(p_code))
    and regexp_replace(b.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')
  order by g.ordinal;
  if not found then raise exception 'Booking code or phone number did not match'; end if;
end
$$;
grant execute on function public.get_booking_passes(text, text) to anon, authenticated;

create or replace function public.verify_seating_pass(p_token uuid)
returns jsonb language sql security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'valid', true,
    'guest_name', g.display_name,
    'family', b.family,
    'booking_code', b.code,
    'side', b.side,
    'table_id', s.table_id,
    'seat', s.seat,
    'seat_label', 'T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0')
  )
  from public.individual_guests g
  join public.bookings b on b.id = g.booking_id
  join public.seats s on s.guest_id = g.id
  where g.pass_token = p_token
$$;
grant execute on function public.verify_seating_pass(uuid) to anon, authenticated;

create or replace function public.create_table_exchange_request(
  p_requester_code text,
  p_phone text,
  p_target_table integer,
  p_suggested_tables integer[] default '{}'
) returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  requester public.bookings;
  target public.bookings;
  requester_table integer;
  target_count integer;
  request_id uuid;
begin
  select * into requester from public.bookings
    where upper(code) = upper(trim(p_requester_code))
      and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if not found then raise exception 'Booking code or phone number did not match'; end if;
  select min(table_id), count(distinct table_id) into requester_table, target_count
    from public.seats where booking_id = requester.id;
  if target_count <> 1 or (select count(*) from public.seats where booking_id = requester.id) > 8 then
    raise exception 'Exchanges are available for bookings seated at one table with up to 8 guests';
  end if;
  if (select count(distinct booking_id) from public.seats where table_id = requester_table) <> 1 then
    raise exception 'This booking shares its table with another family and cannot be exchanged as a whole table';
  end if;
  if (select count(distinct booking_id) from public.seats where table_id = p_target_table) <> 1 then
    raise exception 'Choose a table occupied by only one family for a whole-table exchange';
  end if;
  select b.* into target
    from public.seats s join public.bookings b on b.id = s.booking_id
    where s.table_id = p_target_table and b.id <> requester.id
    limit 1;
  if not found then raise exception 'The selected table is not occupied by another family'; end if;
  if requester.side <> target.side then raise exception 'Tables can only be exchanged within the same wedding side'; end if;
  if cardinality(coalesce(p_suggested_tables, '{}')) > 10
     or exists (select 1 from unnest(coalesce(p_suggested_tables, '{}')) t where t not between 1 and 50) then
    raise exception 'Suggested tables must be valid hall tables';
  end if;
  if exists (
    select 1
    from unnest(coalesce(p_suggested_tables, '{}')) candidate
    where candidate in (requester_table, p_target_table)
       or (candidate <= 25) <> (requester_table <= 25)
       or exists (select 1 from public.seats where table_id = candidate)
       or not exists (select 1 from public.tables where id = candidate and not locked)
  ) then
    raise exception 'Alternative tables must be empty, unlocked tables on the same wedding side';
  end if;
  select id into request_id from public.exchange_requests
    where status = 'pending'
      and least(requester_booking_id, target_booking_id) = least(requester.id, target.id)
      and greatest(requester_booking_id, target_booking_id) = greatest(requester.id, target.id);
  if request_id is not null then raise exception 'An exchange request is already pending for this family'; end if;
  insert into public.exchange_requests (
    requester_booking_id, target_booking_id, requester_table_id, target_table_id, suggested_tables
  ) values (requester.id, target.id, requester_table, p_target_table, coalesce(p_suggested_tables, '{}'))
  returning id into request_id;
  insert into public.audit_history (actor_id, action, booking_id, details)
    values (null, 'exchange_requested', requester.id, jsonb_build_object('request_id', request_id));
  return request_id;
end
$$;
grant execute on function public.create_table_exchange_request(text, text, integer, integer[]) to anon, authenticated;

create or replace function public.read_exchange_requests(p_booking_code text, p_phone text)
returns setof jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  booking_id uuid;
begin
  select id into booking_id from public.bookings
    where upper(code) = upper(trim(p_booking_code))
      and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if booking_id is null then raise exception 'Booking code or phone number did not match'; end if;
  return query
  select jsonb_build_object(
    'id', x.id,
    'status', x.status,
    'requester_family', rb.family,
    'requester_code', rb.code,
    'requester_table', x.requester_table_id,
    'target_table', x.target_table_id,
    'is_recipient', x.target_booking_id = booking_id,
    'requester_new_table', coalesce(h.requester_new_table, x.requester_table_id),
    'target_new_table', h.target_new_table,
    'suggested_tables', x.suggested_tables,
    'created_at', x.created_at
  )
  from public.exchange_requests x
  join public.bookings rb on rb.id = x.requester_booking_id
  left join public.exchange_history h on h.exchange_request_id = x.id
  where (x.requester_booking_id = booking_id or x.target_booking_id = booking_id)
    and x.status in ('pending', 'accepted', 'declined', 'completed')
  order by x.created_at desc;
end
$$;
grant execute on function public.read_exchange_requests(text, text) to anon, authenticated;

drop function if exists public.respond_table_exchange(text, text, uuid, boolean);
drop function if exists public.respond_table_exchange(text, text, uuid, boolean, integer);
create function public.respond_table_exchange(
  p_booking_code text,
  p_phone text,
  p_request_id uuid,
  p_accept boolean,
  p_alternative_table_id integer default null
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  target_booking public.bookings;
  verified_target_id uuid;
  requester_booking public.bookings;
  request_row public.exchange_requests;
  requester_count integer;
  target_count integer;
  target_destination integer;
  requester_seat_numbers integer[];
  target_seat_numbers integer[];
begin
  select id into verified_target_id from public.bookings
    where upper(code) = upper(trim(p_booking_code))
      and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if not found then raise exception 'Booking code or phone number did not match'; end if;
  select * into request_row from public.exchange_requests
    where id = p_request_id and target_booking_id = verified_target_id and status = 'pending';
  if not found then raise exception 'Pending exchange request not found'; end if;
  if not p_accept then
    update public.exchange_requests set status = 'declined', responded_at = now()
      where id = request_row.id and status = 'pending';
    if not found then raise exception 'The exchange request has already been answered'; end if;
    return jsonb_build_object('status', 'declined');
  end if;
  perform 1 from public.bookings
    where id in (request_row.requester_booking_id, verified_target_id)
    order by id for update;
  select * into target_booking from public.bookings where id = verified_target_id;
  select * into request_row from public.exchange_requests
    where id = p_request_id and target_booking_id = target_booking.id and status = 'pending'
    for update;
  if not found then raise exception 'Pending exchange request not found'; end if;
  target_destination := coalesce(p_alternative_table_id, request_row.requester_table_id);
  if target_destination <> request_row.requester_table_id
     and not target_destination = any(request_row.suggested_tables) then
    raise exception 'Choose the requester table or one of the proposed alternatives';
  end if;

  select * into requester_booking from public.bookings where id = request_row.requester_booking_id;
  perform 1 from public.tables
    where id in (request_row.requester_table_id, request_row.target_table_id, target_destination)
    order by id for update;
  if (select count(distinct booking_id) from public.seats where table_id = request_row.requester_table_id) <> 1
     or (select count(distinct booking_id) from public.seats where table_id = request_row.target_table_id) <> 1 then
    raise exception 'One of the exchange tables is now shared; create a new exchange request';
  end if;
  if (select count(distinct table_id) from public.seats where booking_id = requester_booking.id) <> 1
     or (select min(table_id) from public.seats where booking_id = requester_booking.id) <> request_row.requester_table_id
     or (select count(distinct table_id) from public.seats where booking_id = target_booking.id) <> 1
     or (select min(table_id) from public.seats where booking_id = target_booking.id) <> request_row.target_table_id then
    raise exception 'One of the bookings has changed tables; create a new exchange request';
  end if;
  select count(*) into requester_count from public.seats where booking_id = requester_booking.id;
  select count(*) into target_count from public.seats where booking_id = target_booking.id;
  if requester_count not between 1 and 8 or target_count not between 1 and 8 then
    raise exception 'Both families must occupy exactly one table of up to 8 guests';
  end if;
  if requester_count <> (select count(*) from public.individual_guests where booking_id = requester_booking.id)
     or target_count <> (select count(*) from public.individual_guests where booking_id = target_booking.id) then
    raise exception 'Guest and seat records do not match; contact the administrator before exchanging';
  end if;
  if requester_booking.side <> target_booking.side
     or (request_row.requester_table_id <= 25) <> (request_row.target_table_id <= 25)
     or (target_destination <= 25) <> (request_row.target_table_id <= 25) then
    raise exception 'The exchange no longer satisfies wedding-side separation';
  end if;
  if target_destination <> request_row.requester_table_id and (
    exists (select 1 from public.seats where table_id = target_destination)
    or exists (select 1 from public.tables where id = target_destination and locked)
  ) then
    raise exception 'The suggested alternative table is no longer available';
  end if;
  if exists (
    select 1 from public.booking_preferences pref
    where pref.booking_id = requester_booking.id and pref.wheelchair_required
      and not exists (
        select 1 from public.hall_table_config c
        where c.table_id = request_row.target_table_id and c.step_free_route
          and c.circulation_clearance_cm >= 90 and cardinality(c.accessible_seat_numbers) > 0
      )
  ) or exists (
    select 1 from public.booking_preferences pref
    where pref.booking_id = target_booking.id and pref.wheelchair_required
      and not exists (
        select 1 from public.hall_table_config c
        where c.table_id = target_destination and c.step_free_route
          and c.circulation_clearance_cm >= 90 and cardinality(c.accessible_seat_numbers) > 0
      )
  ) then
    raise exception 'The exchange would move a wheelchair user to an unverified table';
  end if;

  select array_agg(seat order by priority, seat) into requester_seat_numbers
  from (
    select available.seat,
      case when coalesce((select wheelchair_required from public.booking_preferences where booking_id = requester_booking.id), false)
             and available.seat = any(coalesce((select accessible_seat_numbers from public.hall_table_config where table_id = request_row.target_table_id), '{}'))
           then 0 else 1 end as priority
    from generate_series(1, 8) as available(seat)
    order by priority, available.seat
    limit requester_count
  ) selected_seats;
  select array_agg(seat order by priority, seat) into target_seat_numbers
  from (
    select available.seat,
      case when coalesce((select wheelchair_required from public.booking_preferences where booking_id = target_booking.id), false)
             and available.seat = any(coalesce((select accessible_seat_numbers from public.hall_table_config where table_id = target_destination), '{}'))
           then 0 else 1 end as priority
    from generate_series(1, 8) as available(seat)
    order by priority, available.seat
    limit target_count
  ) selected_seats;

  delete from public.seats where booking_id in (requester_booking.id, target_booking.id);
  insert into public.seats (table_id, seat, booking_id, guest_id)
  select request_row.target_table_id, requester_seat_numbers[g.ordinal],
         requester_booking.id, g.id
    from public.individual_guests g where g.booking_id = requester_booking.id;
  insert into public.seats (table_id, seat, booking_id, guest_id)
  select target_destination, target_seat_numbers[g.ordinal],
         target_booking.id, g.id
    from public.individual_guests g where g.booking_id = target_booking.id;
  update public.exchange_requests set status = 'completed', responded_at = now() where id = request_row.id;
  insert into public.exchange_history (
    exchange_request_id, requester_booking_id, target_booking_id, requester_old_table, target_old_table,
    requester_new_table, target_new_table
  ) values (
    request_row.id, requester_booking.id, target_booking.id, request_row.requester_table_id,
    request_row.target_table_id, request_row.target_table_id, target_destination
  );
  insert into public.audit_history (actor_id, action, booking_id, details)
    values (null, 'exchange_completed', requester_booking.id, jsonb_build_object(
      'request_id', request_row.id,
      'requester_new_table', request_row.target_table_id,
      'target_new_table', target_destination
    ));
  return jsonb_build_object('status', 'completed', 'requester_table', request_row.target_table_id,
    'target_table', target_destination);
end
$$;
grant execute on function public.respond_table_exchange(text, text, uuid, boolean, integer) to anon, authenticated;

create or replace function public.store_seating_proposal(p_proposal jsonb)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare proposal_id uuid;
begin
  if not public.is_admin() then raise exception 'Admin only'; end if;
  if jsonb_typeof(p_proposal) <> 'object' or jsonb_typeof(p_proposal -> 'assignments') <> 'array' then
    raise exception 'Proposal must contain an assignments array';
  end if;
  insert into public.seating_proposals (created_by, proposal)
    values (auth.uid(), p_proposal) returning id into proposal_id;
  return proposal_id;
end
$$;
grant execute on function public.store_seating_proposal(jsonb) to authenticated;

create or replace function public.review_seating_proposal(p_proposal_id uuid, p_approve boolean)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  proposal_row public.seating_proposals;
  booking_payload jsonb;
  saved_booking json;
  proposal_seats integer[];
begin
  if not public.is_admin() then raise exception 'Admin only'; end if;
  select * into proposal_row from public.seating_proposals
    where id = p_proposal_id and status = 'pending' for update;
  if not found then raise exception 'Pending proposal not found'; end if;
  if p_approve then
    booking_payload := proposal_row.proposal -> 'new_booking';
    if jsonb_typeof(booking_payload) <> 'object' then
      raise exception 'Proposal does not contain a new booking to approve';
    end if;
    select array_agg(value::integer order by ordinality)
      into proposal_seats
      from jsonb_array_elements_text(booking_payload -> 'seats') with ordinality;
    if coalesce(cardinality(proposal_seats), 0) not between 1 and 8 then
      raise exception 'A solver proposal must seat between 1 and 8 guests at one table';
    end if;
    saved_booking := public.save_booking(
      booking_payload ->> 'family',
      booking_payload ->> 'rep',
      booking_payload ->> 'phone',
      booking_payload ->> 'side',
      proposal_seats,
      null,
      array(select jsonb_array_elements_text(booking_payload -> 'guest_names')),
      coalesce(booking_payload -> 'preferences', '{}'::jsonb),
      false
    );
    update public.seating_proposals
      set status = 'approved', reviewed_at = now(), reviewed_by = auth.uid(),
          proposal = jsonb_set(proposal, '{approved_booking}', saved_booking::jsonb, true)
      where id = p_proposal_id;
  else
    update public.seating_proposals
      set status = 'rejected', reviewed_at = now(), reviewed_by = auth.uid()
      where id = p_proposal_id;
  end if;
end
$$;
grant execute on function public.review_seating_proposal(uuid, boolean) to authenticated;

create or replace function public.audit_seating_configuration()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  record_key text;
  row_data jsonb;
begin
  row_data := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  record_key := coalesce(row_data ->> 'table_id', row_data ->> 'id');
  insert into public.audit_history (actor_id, action, details)
    values (auth.uid(), 'configuration_' || lower(tg_op),
      jsonb_build_object('table_name', tg_table_name, 'record_key', record_key));
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;

drop trigger if exists audit_temperature_zone_changes on public.temperature_zones;
create trigger audit_temperature_zone_changes
  after insert or update or delete on public.temperature_zones
  for each row execute function public.audit_seating_configuration();
drop trigger if exists audit_table_configuration_changes on public.hall_table_config;
create trigger audit_table_configuration_changes
  after insert or update or delete on public.hall_table_config
  for each row execute function public.audit_seating_configuration();
drop trigger if exists audit_family_constraint_changes on public.family_constraints;
create trigger audit_family_constraint_changes
  after insert or update or delete on public.family_constraints
  for each row execute function public.audit_seating_configuration();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.temperature_zones; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.hall_table_config; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.exchange_requests; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.seating_proposals; exception when duplicate_object then null; end;
  end if;
end
$$;

commit;
