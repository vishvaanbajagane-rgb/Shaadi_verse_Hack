-- Store guest ages & uncle status (age > 40) and enforce cross-family uncle separation + grandparent draught protection
alter table public.individual_guests
  add column if not exists age integer check (age between 0 and 120),
  add column if not exists is_uncle boolean not null default false;

-- Keep is_uncle strictly derived from age (40 -> false, 41+ -> true) on every insert/update
create or replace function public.sync_guest_uncle_flag()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.is_uncle := coalesce(new.age > 40, false);
  return new;
end
$$;

drop trigger if exists trg_sync_guest_uncle_flag on public.individual_guests;
create trigger trg_sync_guest_uncle_flag
  before insert or update of age, is_uncle on public.individual_guests
  for each row execute function public.sync_guest_uncle_flag();

update public.individual_guests
set is_uncle = coalesce(age > 40, false);

drop function if exists public.save_booking(text, text, text, text, integer[], uuid, text[], jsonb, boolean);
create or replace function public.save_booking(
  p_family text,
  p_rep text,
  p_phone text,
  p_side text,
  p_seats integer[],
  p_id uuid default null,
  p_guest_names text[] default '{}',
  p_preferences jsonb default '{}',
  p_move_consent boolean default false,
  p_guest_ages integer[] default '{}'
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
  guest_age integer;
  guest_is_uncle boolean;
  guest_index integer := 0;
  other_guest_index integer;
  requested_wheelchair boolean := false;
  requested_grandparents boolean := false;
begin
  if p_id is not null and not public.is_admin() then
    raise exception 'Admin only';
  end if;
  if nullif(trim(p_family), '') is null or nullif(trim(p_rep), '') is null or p_side is null
     or coalesce(p_phone, '') !~ '^[+0-9 ()-]{7,25}$'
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
  if cardinality(coalesce(p_guest_ages, '{}')) not in (0, cardinality(sorted_seats)) then
    raise exception 'Provide one age for each selected seat';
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

  -- Uncle constraint:
  -- 1. Members of the same family (including uncles) may sit together.
  -- 2. An uncle (age > 40) must NOT share a table with ANY guest (uncle or non-uncle) from another family.
  -- 3. Different families may share a table only when no uncle from either family is at that table.
  for guest_index in 1..cardinality(sorted_seats) loop
    guest_age := case
      when cardinality(coalesce(p_guest_ages, '{}')) = 0 then null
      else p_guest_ages[guest_index]
    end;
    if coalesce(guest_age, 0) > 40 then
      if exists (
        select 1
        from public.seats existing_seat
        join public.bookings existing_booking on existing_booking.id = existing_seat.booking_id
        where existing_seat.table_id = sorted_seats[guest_index] / 100
          and (p_id is null or existing_booking.id <> p_id)
          and lower(trim(existing_booking.family)) <> lower(trim(p_family))
      ) then
        raise exception 'An uncle (age > 40) cannot sit at Table T% with guests from another family.', lpad((sorted_seats[guest_index] / 100)::text, 2, '0');
      end if;
    else
      if exists (
        select 1
        from public.seats existing_seat
        join public.individual_guests existing_guest on existing_guest.id = existing_seat.guest_id
        join public.bookings existing_booking on existing_booking.id = existing_seat.booking_id
        where existing_seat.table_id = sorted_seats[guest_index] / 100
          and (p_id is null or existing_booking.id <> p_id)
          and lower(trim(existing_booking.family)) <> lower(trim(p_family))
          and (existing_guest.is_uncle or coalesce(existing_guest.age, 0) > 40)
      ) then
        raise exception 'Table T% already has an uncle (age > 40) from another family.', lpad((sorted_seats[guest_index] / 100)::text, 2, '0');
      end if;
    end if;
  end loop;

  requested_wheelchair := coalesce((p_preferences ->> 'wheelchair_required')::boolean, false);
  requested_grandparents := coalesce((p_preferences ->> 'grandparents_seating')::boolean, false);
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
  if requested_grandparents and exists (
    select 1
    from unnest(sorted_seats) x
    join public.hall_table_config c on c.table_id = x / 100
    where c.draft_exposed
  ) then
    raise exception 'Grandparent comfort seating must be away from draught-exposed tables';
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
    requested_grandparents,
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
    guest_age := case
      when cardinality(coalesce(p_guest_ages, '{}')) = 0 then null
      else p_guest_ages[guest_index]
    end;
    if guest_age is not null and (guest_age < 0 or guest_age > 120) then
      raise exception 'Guest age must be between 0 and 120';
    end if;
    guest_is_uncle := coalesce(guest_age > 40, false);
    if nullif(guest_name, '') is null then raise exception 'Guest names cannot be empty'; end if;
    insert into public.individual_guests (booking_id, ordinal, display_name, age, is_uncle)
      values (b.id, guest_index, left(guest_name, 120), guest_age, guest_is_uncle) returning * into guest_row;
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
grant execute on function public.save_booking(text, text, text, text, integer[], uuid, text[], jsonb, boolean, integer[]) to anon, authenticated;

-- Publicly expose which tables already have an uncle (age > 40) from a family (without leaking personal names/phones)
-- so the RSVP map can enforce the cross-family uncle separation rule before submission.
create or replace function public.get_table_uncle_families()
returns table(table_id integer, family text)
language sql security definer
set search_path = public, pg_temp
as $$
  select distinct s.table_id, b.family
  from public.seats s
  join public.individual_guests g on g.id = s.guest_id
  join public.bookings b on b.id = s.booking_id
  where g.is_uncle or coalesce(g.age, 0) > 40;
$$;
grant execute on function public.get_table_uncle_families() to anon, authenticated;

-- Also enforce the cross-family uncle rule at table-level for any direct INSERT/UPDATE on seats
create or replace function public.enforce_seat_uncle_rule()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
declare
  new_family text;
  new_is_uncle boolean := false;
begin
  select family into new_family from public.bookings where id = new.booking_id;
  if new.guest_id is not null then
    select (is_uncle or coalesce(age, 0) > 40) into new_is_uncle
    from public.individual_guests where id = new.guest_id;
  end if;
  if coalesce(new_is_uncle, false) then
    if exists (
      select 1 from public.seats s
      join public.bookings b on b.id = s.booking_id
      where s.table_id = new.table_id
        and s.booking_id <> new.booking_id
        and lower(trim(b.family)) <> lower(trim(new_family))
    ) then
      raise exception 'An uncle (age > 40) cannot share a table with guests from another family.';
    end if;
  else
    if exists (
      select 1 from public.seats s
      join public.individual_guests g on g.id = s.guest_id
      join public.bookings b on b.id = s.booking_id
      where s.table_id = new.table_id
        and s.booking_id <> new.booking_id
        and lower(trim(b.family)) <> lower(trim(new_family))
        and (g.is_uncle or coalesce(g.age, 0) > 40)
    ) then
      raise exception 'This table already has an uncle (age > 40) from another family.';
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists trg_enforce_seat_uncle_rule on public.seats;
create trigger trg_enforce_seat_uncle_rule
  before insert or update of table_id, booking_id, guest_id on public.seats
  for each row execute function public.enforce_seat_uncle_rule();
