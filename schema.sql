create table admins (user_id uuid primary key references auth.users);
create table tables (id int primary key check (id between 1 and 50), locked boolean not null default false, locked_for text);
insert into tables (id) select generate_series(1,50);
create table bookings (
  id uuid primary key default gen_random_uuid(),
  code text unique not null default 'WED-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),
  family text not null, rep text not null, phone text not null,
  side text not null check (side in ('Bride','Groom')),
  created_at timestamptz default now());
create table seats (
  table_id int references tables, seat int check (seat between 1 and 8),
  booking_id uuid not null references bookings on delete cascade,
  primary key (table_id, seat));  -- one reservation per seat

create function is_admin() returns boolean language sql security definer set search_path = public as
$$ select exists (select 1 from admins where user_id = auth.uid()) $$;

alter table admins enable row level security;
alter table tables enable row level security;
alter table bookings enable row level security;
alter table seats enable row level security;
create policy r on tables for select using (true);
create policy r on seats for select using (true);
create policy u on tables for update using (is_admin());
create policy a on bookings for all using (is_admin());

-- p_seats are numbers: table*100 + seat (T03-S07 = 307). Runs as one transaction.
create function save_booking(p_family text, p_rep text, p_phone text, p_side text, p_seats int[], p_id uuid default null)
returns json language plpgsql security definer set search_path = public as $$
declare b bookings; s int; t tables;
begin
  if p_id is not null and not is_admin() then raise exception 'Admin only'; end if;
  if coalesce(trim(p_family),'') = '' or coalesce(trim(p_rep),'') = '' or coalesce(p_phone,'') !~ '^[+0-9 ()-]{7,20}$'
    then raise exception 'Enter family name, representative and a valid phone number'; end if;
  if coalesce(cardinality(p_seats),0) not between 1 and 50 then raise exception 'Choose 1 to 50 seats'; end if;
  perform 1 from tables where id in (select x/100 from unnest(p_seats) x) order by id for update;
  if p_id is null then
    insert into bookings (family,rep,phone,side) values (trim(p_family),trim(p_rep),p_phone,p_side) returning * into b;
  else
    update bookings set family=trim(p_family), rep=trim(p_rep), phone=p_phone, side=p_side where id=p_id returning * into b;
    if not found then raise exception 'Booking not found'; end if;
    delete from seats where booking_id = p_id;
  end if;
  foreach s in array p_seats loop
    select * into t from tables where id = s/100;
    if not found then raise exception 'Unknown table'; end if;
    if (p_side='Bride') <> (t.id <= 25) then raise exception 'Table % is not on the % side', t.id, p_side; end if;
    if t.locked and not is_admin() and lower(coalesce(t.locked_for,'')) <> lower(trim(p_family))
      then raise exception 'Table % is locked', t.id; end if;
    insert into seats values (t.id, s%100, b.id);
  end loop;
  return row_to_json(b);
exception when unique_violation then
  raise exception 'A seat was just taken. Please choose another.';
end $$;

grant execute on function save_booking to anon, authenticated;
alter publication supabase_realtime add table seats, tables;
