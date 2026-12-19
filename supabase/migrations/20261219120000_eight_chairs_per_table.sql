alter table public.seats drop constraint if exists seats_seat_check;
alter table public.seats
  add constraint seats_seat_check check (seat between 1 and 8);
