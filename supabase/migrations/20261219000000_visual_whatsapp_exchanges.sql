begin;

alter table public.exchange_requests
  add column if not exists request_reference text,
  add column if not exists receiver_booking_id uuid generated always as (target_booking_id) stored,
  add column if not exists requester_current_table_id integer generated always as (requester_table_id) stored,
  add column if not exists receiver_current_table_id integer generated always as (target_table_id) stored,
  add column if not exists completed_at timestamptz;

update public.exchange_requests
set request_reference = 'EX-' || upper(substr(replace(id::text, '-', ''), 1, 12))
where request_reference is null;

alter table public.exchange_requests
  alter column request_reference set not null;
create unique index if not exists exchange_requests_reference_unique
  on public.exchange_requests (request_reference);

alter table public.exchange_history
  add column if not exists requester_seat_labels text[] not null default '{}',
  add column if not exists receiver_seat_labels text[] not null default '{}';

create table if not exists public.whatsapp_notifications (
  id uuid primary key default gen_random_uuid(),
  exchange_request_id uuid not null references public.exchange_requests(id) on delete cascade,
  request_reference text not null,
  notification_type text not null check (notification_type in (
    'exchange_request', 'exchange_declined', 'exchange_confirmed'
  )),
  recipient_booking_id uuid not null references public.bookings(id) on delete cascade,
  recipient_phone text not null,
  template_name text not null,
  template_params jsonb not null default '[]'::jsonb check (jsonb_typeof(template_params) = 'array'),
  idempotency_key text not null unique,
  status text not null default 'pending' check (status in (
    'pending', 'sending', 'sent', 'delivered', 'read', 'failed'
  )),
  attempts integer not null default 0 check (attempts >= 0),
  provider_message_id text unique,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists whatsapp_notifications_admin_queue
  on public.whatsapp_notifications (status, created_at desc);
create index if not exists whatsapp_notifications_reference
  on public.whatsapp_notifications (request_reference, status);
alter table public.whatsapp_notifications enable row level security;
drop policy if exists whatsapp_notifications_admin on public.whatsapp_notifications;
create policy whatsapp_notifications_admin on public.whatsapp_notifications
  for select using (public.is_admin());

create or replace function public.get_exchange_booking(p_booking_code text, p_phone text)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  booking_row public.bookings;
  current_table integer;
  guest_count integer;
  preference_row public.booking_preferences;
  temperature_value numeric;
  zone_label text;
begin
  select * into booking_row
  from public.bookings
  where upper(code) = upper(trim(p_booking_code))
    and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if not found then raise exception 'Booking reference or contact number did not match'; end if;

  select min(table_id), count(*) into current_table, guest_count
  from public.seats where booking_id = booking_row.id;
  if guest_count = 0 then raise exception 'No seats are currently assigned to this booking'; end if;
  select * into preference_row from public.booking_preferences where booking_id = booking_row.id;
  select z.temperature_c, z.label into temperature_value, zone_label
  from public.hall_table_config c
  join public.temperature_zones z on z.id = c.zone_id
  where c.table_id = current_table;

  return jsonb_build_object(
    'family', booking_row.family,
    'side', booking_row.side,
    'current_table', current_table,
    'guest_count', guest_count,
    'seats', coalesce((
      select jsonb_agg('T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0') order by g.ordinal)
      from public.seats s
      join public.individual_guests g on g.id = s.guest_id
      where s.booking_id = booking_row.id
    ), '[]'::jsonb),
    'temperature_preference', coalesce(preference_row.temperature_preference, 'none'),
    'wheelchair_required', coalesce(preference_row.wheelchair_required, false),
    'temperature_c', temperature_value,
    'zone_label', zone_label
  );
end
$$;
grant execute on function public.get_exchange_booking(text, text) to anon, authenticated;

create or replace function public.get_exchange_booking_by_phone(p_phone text)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  booking_row public.bookings;
  result jsonb;
  match_count integer;
begin
  select count(*) into match_count
  from public.bookings
  where regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if match_count = 0 then raise exception 'No booking matches this WhatsApp number'; end if;
  if match_count > 1 then raise exception 'More than one booking matches this WhatsApp number'; end if;
  select * into booking_row
  from public.bookings
  where regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  result := public.get_exchange_booking(booking_row.code, p_phone);
  return jsonb_set(result, '{booking_code}', to_jsonb(booking_row.code), true);
end;
$$;
grant execute on function public.get_exchange_booking_by_phone(text) to anon, authenticated;

create or replace function public.preview_table_exchange(
  p_booking_code text,
  p_phone text,
  p_target_table integer
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  requester public.bookings;
  target public.bookings;
  requester_table integer;
  requester_count integer;
  requester_table_count integer;
  target_count integer;
  target_family_count integer;
  requester_pref public.booking_preferences;
  target_pref public.booking_preferences;
  requester_temperature numeric;
  target_temperature numeric;
  requester_accessible integer[];
  target_accessible integer[];
  requester_seats text[];
  target_seats text[];
  eligible boolean := true;
  reason text := '';
  warning text := '';
begin
  select * into requester from public.bookings
  where upper(code) = upper(trim(p_booking_code))
    and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if not found then raise exception 'Booking reference or contact number did not match'; end if;
  if p_target_table not between 1 and 50 then raise exception 'Select a table on the seating map'; end if;

  select min(table_id), count(*), count(distinct table_id)
    into requester_table, requester_count, requester_table_count
  from public.seats where booking_id = requester.id;
  select count(distinct booking_id) into target_family_count
  from public.seats where table_id = p_target_table;
  select b.* into target
  from public.seats s join public.bookings b on b.id = s.booking_id
  where s.table_id = p_target_table and b.id <> requester.id
  order by b.id limit 1;
  select count(*) into target_count from public.seats where table_id = p_target_table;

  select * into requester_pref from public.booking_preferences where booking_id = requester.id;
  if target.id is not null then
    select * into target_pref from public.booking_preferences where booking_id = target.id;
  end if;
  select z.temperature_c, coalesce(c.accessible_seat_numbers, '{}')
    into requester_temperature, requester_accessible
  from public.hall_table_config c join public.temperature_zones z on z.id = c.zone_id
  where c.table_id = requester_table;
  select z.temperature_c, coalesce(c.accessible_seat_numbers, '{}')
    into target_temperature, target_accessible
  from public.hall_table_config c join public.temperature_zones z on z.id = c.zone_id
  where c.table_id = p_target_table;

  select array_agg('T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0') order by s.seat)
    into requester_seats from public.seats s where s.booking_id = requester.id;
  select array_agg('T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0') order by s.seat)
    into target_seats from public.seats s where s.table_id = p_target_table;

  if requester_count not between 1 and 8 or requester_table is null or requester_table_count <> 1 then
    eligible := false; reason := 'Your booking must have 1–8 guests assigned to a single table.';
  elsif target.id is null or target_family_count = 0 then
    eligible := false; reason := 'Select an occupied table assigned to another family.';
  elsif target_family_count <> 1 then
    eligible := false; reason := 'This table is shared by multiple families and cannot be exchanged as a whole.';
  elsif p_target_table = requester_table then
    eligible := false; reason := 'This is already your current table.';
  elsif target_count not between 1 and 8 then
    eligible := false; reason := 'The other booking does not fit within one table.';
  elsif requester.side <> target.side or (requester_table <= 25) <> (p_target_table <= 25) then
    eligible := false; reason := 'Tables can only be exchanged on the same wedding side.';
  elsif coalesce(requester_pref.wheelchair_required, false) and not exists (
    select 1 from public.hall_table_config c
    where c.table_id = p_target_table and c.step_free_route
      and c.circulation_clearance_cm >= 90
      and cardinality(c.accessible_seat_numbers) > 0
  ) then
    eligible := false; reason := 'The requested table has no verified accessible seating and step-free route.';
  elsif coalesce(target_pref.wheelchair_required, false) and not exists (
    select 1 from public.hall_table_config c
    where c.table_id = requester_table and c.step_free_route
      and c.circulation_clearance_cm >= 90
      and cardinality(c.accessible_seat_numbers) > 0
  ) then
    eligible := false; reason := 'Your table has no verified accessible seating required by the other family.';
  end if;

  if coalesce(requester_pref.temperature_preference, 'none') = 'cooler'
      and target_temperature > requester_temperature
    or coalesce(requester_pref.temperature_preference, 'none') = 'warmer'
      and target_temperature < requester_temperature
    or coalesce(requester_pref.temperature_preference, 'none') = 'neutral'
      and abs(target_temperature - 26) > abs(requester_temperature - 26) then
    warning := 'The requested table may be less comfortable for your temperature preference.';
  end if;
  return jsonb_build_object(
    'requester_family', requester.family,
    'requester_table', requester_table,
    'requester_guest_count', requester_count,
    'requester_seats', coalesce(to_jsonb(requester_seats), '[]'::jsonb),
    'proposed_requester_seats', coalesce((
      select jsonb_agg('T' || lpad(p_target_table::text, 2, '0') || '-S' || lpad(candidate.seat::text, 2, '0') order by candidate.priority, candidate.seat)
      from (
        select available.seat,
          case when coalesce(requester_pref.wheelchair_required, false) and available.seat = any(target_accessible)
            then 0 else 1 end as priority
        from generate_series(1, 8) available(seat)
        order by priority, available.seat
        limit requester_count
      ) candidate
    ), '[]'::jsonb),
    'requester_temperature_c', requester_temperature,
    'requester_zone', (select label from public.temperature_zones z join public.hall_table_config c on c.zone_id = z.id where c.table_id = requester_table),
    'requester_wheelchair_required', coalesce(requester_pref.wheelchair_required, false),
    'target_family', target.family,
    'target_table', p_target_table,
    'target_guest_count', target_count,
    'target_seats', coalesce(to_jsonb(target_seats), '[]'::jsonb),
    'proposed_target_seats', coalesce((
      select jsonb_agg('T' || lpad(requester_table::text, 2, '0') || '-S' || lpad(candidate.seat::text, 2, '0') order by candidate.priority, candidate.seat)
      from (
        select available.seat,
          case when coalesce(target_pref.wheelchair_required, false) and available.seat = any(requester_accessible)
            then 0 else 1 end as priority
        from generate_series(1, 8) available(seat)
        order by priority, available.seat
        limit target_count
      ) candidate
    ), '[]'::jsonb),
    'target_temperature_c', target_temperature,
    'target_zone', (select label from public.temperature_zones z join public.hall_table_config c on c.zone_id = z.id where c.table_id = p_target_table),
    'target_wheelchair_required', coalesce(target_pref.wheelchair_required, false),
    'eligible', eligible,
    'reason', reason,
    'temperature_warning', warning
  );
end
$$;
grant execute on function public.preview_table_exchange(text, text, integer) to anon, authenticated;

drop function if exists public.create_table_exchange_request(text, text, integer, integer[]);
create or replace function public.create_table_exchange_request(
  p_requester_code text,
  p_phone text,
  p_target_table integer,
  p_suggested_tables integer[] default '{}'
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  requester public.bookings;
  receiver public.bookings;
  requester_table integer;
  requester_count integer;
  requester_table_count integer;
  receiver_count integer;
  receiver_families integer;
  requester_id uuid;
  receiver_id uuid;
  request_id uuid;
  exchange_ref text;
  preview jsonb;
begin
  select * into requester from public.bookings
  where upper(code) = upper(trim(p_requester_code))
    and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if not found then raise exception 'Booking reference or contact number did not match'; end if;

  requester_id := requester.id;
  select b.id into receiver_id
  from public.seats s join public.bookings b on b.id = s.booking_id
  where s.table_id = p_target_table and b.id <> requester_id
  order by b.id limit 1;
  if receiver_id is null then raise exception 'Select an occupied table assigned to another family'; end if;
  perform 1 from public.bookings where id in (requester_id, receiver_id) order by id for update;
  select * into requester from public.bookings where id = requester_id;
  select * into receiver from public.bookings where id = receiver_id;

  select min(table_id), count(*), count(distinct table_id)
    into requester_table, requester_count, requester_table_count
  from public.seats where booking_id = requester.id;
  select count(*), count(distinct booking_id) into receiver_count, receiver_families
  from public.seats where table_id = p_target_table;
  if requester_count not between 1 and 8 or requester_table is null or requester_table_count <> 1 then raise exception 'Your booking must have 1–8 guests assigned to a single table'; end if;
  if receiver_families <> 1 or receiver_count not between 1 and 8 then raise exception 'The selected table must belong exclusively to one family with 1–8 guests'; end if;
  if not exists (select 1 from public.seats where table_id = p_target_table and booking_id = receiver.id) then
    raise exception 'The selected table assignment changed. Choose a table again';
  end if;
  if requester_table = p_target_table then raise exception 'Choose another family''s occupied table'; end if;
  if requester.side <> receiver.side or (requester_table <= 25) <> (p_target_table <= 25) then
    raise exception 'Tables can only be exchanged on the same wedding side';
  end if;
  if exists (
    select 1 from public.exchange_requests x
    where x.status = 'pending'
      and (x.requester_booking_id in (requester_id, receiver_id) or x.target_booking_id in (requester_id, receiver_id))
  ) then raise exception 'One of these families already has a pending exchange request'; end if;
  if cardinality(coalesce(p_suggested_tables, '{}')) <> 0 then
    raise exception 'Alternative tables are selected through the visual exchange map, not entered manually';
  end if;

  preview := public.preview_table_exchange(p_requester_code, p_phone, p_target_table);
  if not coalesce((preview ->> 'eligible')::boolean, false) then
    raise exception '%', coalesce(preview ->> 'reason', 'The exchange is no longer eligible');
  end if;
  insert into public.exchange_requests (
    requester_booking_id, target_booking_id, requester_table_id, target_table_id,
    suggested_tables, request_reference
  ) values (
    requester.id, receiver.id, requester_table, p_target_table, '{}',
    'EX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
  ) returning id, request_reference into request_id, exchange_ref;

  insert into public.whatsapp_notifications (
    exchange_request_id, request_reference, notification_type, recipient_booking_id,
    recipient_phone, template_name, template_params, idempotency_key
  ) values (
    request_id, exchange_ref, 'exchange_request', receiver.id, receiver.phone,
    'exchange_request',
    jsonb_build_array(receiver.family, requester.family, lpad(requester_table::text, 2, '0'), lpad(p_target_table::text, 2, '0'), exchange_ref),
    exchange_ref || ':exchange_request:' || receiver.id::text
  );
  insert into public.audit_history (actor_id, action, booking_id, details)
    values (null, 'exchange_requested', requester.id, jsonb_build_object('request_reference', exchange_ref));
  return jsonb_build_object('request_reference', exchange_ref, 'status', 'pending');
end
$$;
grant execute on function public.create_table_exchange_request(text, text, integer, integer[]) to anon, authenticated;

create or replace function public.read_exchange_requests(p_booking_code text, p_phone text)
returns setof jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  verified_booking_id uuid;
begin
  select id into verified_booking_id from public.bookings
  where upper(code) = upper(trim(p_booking_code))
    and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if verified_booking_id is null then raise exception 'Booking reference or contact number did not match'; end if;
  return query
  select jsonb_build_object(
    'request_reference', x.request_reference,
    'status', x.status,
    'requester_family', rb.family,
    'receiver_family', tb.family,
    'requester_table', x.requester_table_id,
    'target_table', x.target_table_id,
    'is_recipient', x.target_booking_id = verified_booking_id,
    'requester_new_table', coalesce(h.requester_new_table, x.requester_table_id),
    'target_new_table', h.target_new_table,
    'requester_seats', coalesce(to_jsonb(h.requester_seat_labels), '[]'::jsonb),
    'receiver_seats', coalesce(to_jsonb(h.receiver_seat_labels), '[]'::jsonb),
    'created_at', x.created_at,
    'responded_at', x.responded_at,
    'completed_at', x.completed_at
  )
  from public.exchange_requests x
  join public.bookings rb on rb.id = x.requester_booking_id
  join public.bookings tb on tb.id = x.target_booking_id
  left join public.exchange_history h on h.exchange_request_id = x.id
  where (x.requester_booking_id = verified_booking_id or x.target_booking_id = verified_booking_id)
    and x.status in ('pending', 'declined', 'completed')
  order by x.created_at desc;
end
$$;
grant execute on function public.read_exchange_requests(text, text) to anon, authenticated;

drop function if exists public.respond_table_exchange(text, text, uuid, boolean);
drop function if exists public.respond_table_exchange(text, text, uuid, boolean, integer);
create function public.respond_table_exchange(
  p_booking_code text,
  p_phone text,
  p_request_reference text,
  p_accept boolean,
  p_alternative_table_id integer default null
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  receiver public.bookings;
  requester public.bookings;
  request_row public.exchange_requests;
  requester_count integer;
  receiver_count integer;
  requester_seat_numbers integer[];
  receiver_seat_numbers integer[];
  requester_labels text[];
  receiver_labels text[];
  requester_pref public.booking_preferences;
  receiver_pref public.booking_preferences;
  requester_family_count integer;
  receiver_family_count integer;
begin
  select * into receiver from public.bookings
  where upper(code) = upper(trim(p_booking_code))
    and regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if not found then raise exception 'Booking reference or contact number did not match'; end if;

  select * into request_row from public.exchange_requests
  where request_reference = upper(trim(p_request_reference))
    and target_booking_id = receiver.id and status = 'pending'
  for update;
  if not found then raise exception 'Pending exchange request not found'; end if;

  perform 1 from public.bookings
  where id in (request_row.requester_booking_id, receiver.id) order by id for update;
  select * into requester from public.bookings where id = request_row.requester_booking_id;
  select * into receiver from public.bookings where id = receiver.id;
  if requester.id is null or receiver.id is null then raise exception 'One of the bookings no longer exists'; end if;

  if not p_accept then
    update public.exchange_requests set status = 'declined', responded_at = now()
      where id = request_row.id and status = 'pending';
    if not found then raise exception 'The exchange request has already been answered'; end if;
    insert into public.whatsapp_notifications (
      exchange_request_id, request_reference, notification_type, recipient_booking_id,
      recipient_phone, template_name, template_params, idempotency_key
    ) values (
      request_row.id, request_row.request_reference, 'exchange_declined', requester.id,
      requester.phone, 'exchange_declined',
      jsonb_build_array(requester.family, receiver.family, request_row.request_reference),
      request_row.request_reference || ':exchange_declined:' || requester.id::text
    ) on conflict (idempotency_key) do nothing;
    return jsonb_build_object('status', 'declined', 'request_reference', request_row.request_reference);
  end if;

  if p_alternative_table_id is not null and p_alternative_table_id <> request_row.requester_table_id then
    raise exception 'Choose the visually displayed direct exchange table';
  end if;
  perform 1 from public.tables
    where id in (request_row.requester_table_id, request_row.target_table_id)
    order by id for update;
  if (select count(distinct booking_id) from public.seats where table_id = request_row.requester_table_id) <> 1
     or (select count(distinct booking_id) from public.seats where table_id = request_row.target_table_id) <> 1 then
    raise exception 'One of the exchange tables is now shared; no seats were changed';
  end if;
  if (select count(distinct table_id) from public.seats where booking_id = requester.id) <> 1
     or (select min(table_id) from public.seats where booking_id = requester.id) <> request_row.requester_table_id
     or (select count(distinct table_id) from public.seats where booking_id = receiver.id) <> 1
     or (select min(table_id) from public.seats where booking_id = receiver.id) <> request_row.target_table_id then
    raise exception 'A booking assignment changed; no seats were changed';
  end if;
  select count(*), count(distinct booking_id) into requester_count, requester_family_count
    from public.seats where table_id = request_row.requester_table_id;
  select count(*), count(distinct booking_id) into receiver_count, receiver_family_count
    from public.seats where table_id = request_row.target_table_id;
  if requester_count not between 1 and 8 or receiver_count not between 1 and 8
     or requester_family_count <> 1 or receiver_family_count <> 1 then
    raise exception 'Both families must fit exclusively at one table; no seats were changed';
  end if;
  if requester_count <> (select count(*) from public.individual_guests where booking_id = requester.id)
     or receiver_count <> (select count(*) from public.individual_guests where booking_id = receiver.id) then
    raise exception 'Guest and seat records do not match; no seats were changed';
  end if;
  if exists (
    select 1 from generate_series(1, requester_count) ordinal
    where not exists (select 1 from public.individual_guests g where g.booking_id = requester.id and g.ordinal = ordinal)
  ) or exists (
    select 1 from generate_series(1, receiver_count) ordinal
    where not exists (select 1 from public.individual_guests g where g.booking_id = receiver.id and g.ordinal = ordinal)
  ) then
    raise exception 'Guest seat ordering is invalid; no seats were changed';
  end if;
  if requester.side <> receiver.side
     or (request_row.requester_table_id <= 25) <> (request_row.target_table_id <= 25) then
    raise exception 'The exchange no longer satisfies wedding-side separation';
  end if;
  select * into requester_pref from public.booking_preferences where booking_id = requester.id;
  select * into receiver_pref from public.booking_preferences where booking_id = receiver.id;
  if coalesce(requester_pref.wheelchair_required, false) and not exists (
    select 1 from public.hall_table_config c
    where c.table_id = request_row.target_table_id and c.step_free_route
      and c.circulation_clearance_cm >= 90 and cardinality(c.accessible_seat_numbers) > 0
  ) then raise exception 'The destination table does not meet the requester accessibility requirements'; end if;
  if coalesce(receiver_pref.wheelchair_required, false) and not exists (
    select 1 from public.hall_table_config c
    where c.table_id = request_row.requester_table_id and c.step_free_route
      and c.circulation_clearance_cm >= 90 and cardinality(c.accessible_seat_numbers) > 0
  ) then raise exception 'The destination table does not meet the receiver accessibility requirements'; end if;

  select array_agg(seat order by priority, seat) into requester_seat_numbers
  from (
    select available.seat,
      case when coalesce(requester_pref.wheelchair_required, false)
        and available.seat = any(coalesce((select accessible_seat_numbers from public.hall_table_config where table_id = request_row.target_table_id), '{}'))
      then 0 else 1 end as priority
    from generate_series(1, 8) available(seat)
    order by priority, available.seat limit requester_count
  ) seats;
  select array_agg(seat order by priority, seat) into receiver_seat_numbers
  from (
    select available.seat,
      case when coalesce(receiver_pref.wheelchair_required, false)
        and available.seat = any(coalesce((select accessible_seat_numbers from public.hall_table_config where table_id = request_row.requester_table_id), '{}'))
      then 0 else 1 end as priority
    from generate_series(1, 8) available(seat)
    order by priority, available.seat limit receiver_count
  ) seats;

  delete from public.seats where booking_id in (requester.id, receiver.id);
  insert into public.seats (table_id, seat, booking_id, guest_id)
  select request_row.target_table_id, requester_seat_numbers[g.ordinal], requester.id, g.id
  from public.individual_guests g where g.booking_id = requester.id;
  insert into public.seats (table_id, seat, booking_id, guest_id)
  select request_row.requester_table_id, receiver_seat_numbers[g.ordinal], receiver.id, g.id
  from public.individual_guests g where g.booking_id = receiver.id;

  select array_agg('T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0') order by g.ordinal)
    into requester_labels from public.seats s join public.individual_guests g on g.id = s.guest_id where s.booking_id = requester.id;
  select array_agg('T' || lpad(s.table_id::text, 2, '0') || '-S' || lpad(s.seat::text, 2, '0') order by g.ordinal)
    into receiver_labels from public.seats s join public.individual_guests g on g.id = s.guest_id where s.booking_id = receiver.id;

  update public.exchange_requests
    set status = 'completed', responded_at = now(), completed_at = now()
    where id = request_row.id and status = 'pending';
  if not found then raise exception 'The exchange request has already been answered'; end if;
  insert into public.exchange_history (
    exchange_request_id, requester_booking_id, target_booking_id,
    requester_old_table, target_old_table, requester_new_table, target_new_table,
    requester_seat_labels, receiver_seat_labels
  ) values (
    request_row.id, requester.id, receiver.id,
    request_row.requester_table_id, request_row.target_table_id,
    request_row.target_table_id, request_row.requester_table_id,
    requester_labels, receiver_labels
  );
  insert into public.whatsapp_notifications (
    exchange_request_id, request_reference, notification_type, recipient_booking_id,
    recipient_phone, template_name, template_params, idempotency_key
  ) values
    (request_row.id, request_row.request_reference, 'exchange_confirmed', requester.id, requester.phone,
     'exchange_confirmed', jsonb_build_array(requester.family, lpad(request_row.target_table_id::text, 2, '0'), array_to_string(requester_labels, ', ')),
     request_row.request_reference || ':exchange_confirmed:' || requester.id::text),
    (request_row.id, request_row.request_reference, 'exchange_confirmed', receiver.id, receiver.phone,
     'exchange_confirmed', jsonb_build_array(receiver.family, lpad(request_row.requester_table_id::text, 2, '0'), array_to_string(receiver_labels, ', ')),
     request_row.request_reference || ':exchange_confirmed:' || receiver.id::text)
  on conflict (idempotency_key) do nothing;
  insert into public.audit_history (actor_id, action, booking_id, details)
    values (null, 'exchange_completed', requester.id, jsonb_build_object(
      'request_reference', request_row.request_reference,
      'requester_new_table', request_row.target_table_id,
      'receiver_new_table', request_row.requester_table_id
    ));
  return jsonb_build_object(
    'status', 'completed',
    'request_reference', request_row.request_reference,
    'requester_new_table', request_row.target_table_id,
    'receiver_new_table', request_row.requester_table_id,
    'requester_seats', to_jsonb(requester_labels),
    'receiver_seats', to_jsonb(receiver_labels)
  );
end
$$;
grant execute on function public.respond_table_exchange(text, text, text, boolean, integer) to anon, authenticated;

create or replace function public.claim_exchange_whatsapp_notifications(
  p_request_reference text,
  p_booking_code text,
  p_phone text
) returns setof jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  verified_booking_id uuid;
begin
  select b.id into verified_booking_id
  from public.bookings b
  join public.exchange_requests x on x.requester_booking_id = b.id or x.target_booking_id = b.id
  where x.request_reference = upper(trim(p_request_reference))
    and upper(b.code) = upper(trim(p_booking_code))
    and regexp_replace(b.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')
  limit 1;
  if verified_booking_id is null then raise exception 'Exchange reference or verified contact did not match'; end if;

  return query
  with claimed as (
    update public.whatsapp_notifications n
    set status = 'sending', attempts = attempts + 1, updated_at = now(), error_message = null
    where n.id in (
      select candidate.id from public.whatsapp_notifications candidate
      where candidate.request_reference = upper(trim(p_request_reference))
        and candidate.status = 'pending'
      order by candidate.created_at
      for update skip locked
    )
    returning n.id, n.notification_type, n.recipient_phone, n.template_name, n.template_params
  )
  select jsonb_build_object(
    'id', id, 'notification_type', notification_type, 'recipient_phone', recipient_phone,
    'template_name', template_name, 'template_params', template_params
  ) from claimed;
end
$$;
revoke all on function public.claim_exchange_whatsapp_notifications(text, text, text) from public, anon, authenticated;
grant execute on function public.claim_exchange_whatsapp_notifications(text, text, text) to service_role;

create or replace function public.claim_pending_whatsapp_notifications()
returns setof jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with claimed as (
    update public.whatsapp_notifications n
    set status = 'sending', attempts = attempts + 1, updated_at = now(), error_message = null
    where n.id in (
      select candidate.id from public.whatsapp_notifications candidate
      where candidate.status = 'pending'
      order by candidate.created_at
      for update skip locked
    )
    returning n.id, n.request_reference, n.notification_type, n.recipient_phone, n.template_name, n.template_params
  )
  select jsonb_build_object(
    'id', id, 'request_reference', request_reference, 'notification_type', notification_type,
    'recipient_phone', recipient_phone, 'template_name', template_name, 'template_params', template_params
  ) from claimed;
end
$$;
revoke all on function public.claim_pending_whatsapp_notifications() from public, anon, authenticated;
grant execute on function public.claim_pending_whatsapp_notifications() to service_role;

create or replace function public.retry_whatsapp_notification(p_notification_id uuid)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare notification public.whatsapp_notifications;
begin
  update public.whatsapp_notifications
  set status = 'sending', attempts = attempts + 1, updated_at = now(), error_message = null
  where id = p_notification_id and status = 'failed'
  returning * into notification;
  if not found then raise exception 'Only failed WhatsApp notifications can be retried'; end if;
  return jsonb_build_object(
    'id', notification.id, 'request_reference', notification.request_reference,
    'notification_type', notification.notification_type, 'recipient_phone', notification.recipient_phone,
    'template_name', notification.template_name, 'template_params', notification.template_params
  );
end
$$;
revoke all on function public.retry_whatsapp_notification(uuid) from public, anon, authenticated;
grant execute on function public.retry_whatsapp_notification(uuid) to service_role;

create or replace function public.finish_whatsapp_notification(
  p_notification_id uuid,
  p_status text,
  p_provider_message_id text default null,
  p_error_message text default null
) returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if p_status not in ('sent', 'failed') then raise exception 'Invalid notification result'; end if;
  update public.whatsapp_notifications
  set status = p_status,
      provider_message_id = coalesce(p_provider_message_id, provider_message_id),
      error_message = nullif(left(coalesce(p_error_message, ''), 1000), ''),
      updated_at = now()
  where id = p_notification_id and status = 'sending';
  if not found then raise exception 'Notification claim expired or was already completed'; end if;
end
$$;
revoke all on function public.finish_whatsapp_notification(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_whatsapp_notification(uuid, text, text, text) to service_role;

create or replace function public.record_whatsapp_delivery(p_provider_message_id text, p_status text, p_error_message text default null)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then return; end if;
  update public.whatsapp_notifications
  set status = p_status,
      error_message = case when p_status = 'failed' then nullif(left(coalesce(p_error_message, ''), 1000), '') else error_message end,
      updated_at = now()
  where provider_message_id = p_provider_message_id
    and (case p_status when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else 4 end)
      > (case status when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 when 'failed' then 4 else 0 end);
end
$$;
revoke all on function public.record_whatsapp_delivery(text, text, text) from public, anon, authenticated;
grant execute on function public.record_whatsapp_delivery(text, text, text) to service_role;

commit;
