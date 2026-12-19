# Wedding RSVP setup

The React RSVP provides a 50-table/400-seat map (8 seats per table), bride/groom split, Supabase booking function, admin login, booking management, and CSV export.

## Database

For a new project:
1. Run `schema.sql` in the Supabase SQL Editor.
2. Run `supabase/migrations/20261218000000_seating_enhancements.sql`.
3. Run `supabase/migrations/20261219000000_visual_whatsapp_exchanges.sql`.
4. Run `supabase/migrations/20261219100000_venue_operations.sql`.
5. Run `supabase/migrations/20261219120000_eight_chairs_per_table.sql`.
6. Run `supabase/migrations/20261219140000_data_api_grants_and_auth.sql`.
7. Run `supabase/migrations/20261219150000_guest_ages_uncle_constraint.sql`.
8. Run `supabase/migrations/20261220013000_two_admin_advisory_lock.sql` (do not run the superseded `20261220000000` or `20261220010000` migrations).

For an existing deployment, run the unapplied additive migration(s) only. They preserve booking IDs and existing seat records. Do not rerun the original `schema.sql` over an existing installation.
9. Add both authorized admin users in **Authentication > Users** (disable public sign-ups in **Authentication > Sign In / Providers**), then register their Auth UUIDs in `public.admins`:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users
   where lower(email) in ('btechaids2511307@smvec.ac.in', 'roshanroshan6195@gmail.com')
   on conflict (user_id) do nothing;
   ```

The accessibility map intentionally starts unverified. An admin must measure and configure the accessible seat numbers, continuous step-free route, and at least 90 cm circulation clearance before wheelchair bookings can use those seats. Assignments are rejected server-side if those details are missing.

## Web app

1. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
2. Run `npm install`, then `npm run dev`; use `npm run build` for a production build.
3. Optional: set `VITE_SOLVER_URL` for the optimizer service. The UI remains usable without the service.
4. The supplied model is served from `public/banquet_hall_deck2_wooden_floor.glb` by default. Set `VITE_HALL_GLB_URL` only to override it with a hosted GLB, and configure CORS on that host. Clicking a chair in the 3D model opens the supplied seat-viewer HTML in a sandboxed iframe and moves its camera to that chair. Map exact GLB object names in Admin before enabling 3D database seat selection.

`public/banquet_hall_viewer.html` is copied from the supplied viewer and extended only with a narrow chair-name message bridge. The uploaded source file is untouched. Its embedded GLB is byte-for-byte identical to the separate `.glb` asset. The iframe has scripts enabled but no same-origin access, so the viewer cannot read the app's Supabase session.

The supplied GLB contains 50 table objects with 8 chair nodes each. The RSVP map is configured for 50 tables and 8 seats per table (400 guests). Seat-level view works for the model's named chairs, but logical table booking mappings do not match one-to-one; verify the physical mapping before enabling 3D database seat selection or wheelchair allocation.

## OR-Tools FastAPI service

Python 3.10+ is required. From the project root:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r solver\requirements.txt
$env:SUPABASE_URL = "https://your-project.supabase.co"
$env:SUPABASE_ANON_KEY = "your-publishable-or-anon-key"
$env:ALLOWED_ORIGINS = "http://localhost:5173"
npm run solver:dev
```

The `/solve` endpoint checks the caller's Supabase session and admin membership before returning up to three CP-SAT seating options. An administrator saves a proposal and must approve it; approval creates only the new RSVP after the booking RPC revalidates seats, side, capacity, and accessibility. Confirmed bookings are treated as occupied and are never moved by optimization. Keep the service behind HTTPS and restrict `ALLOWED_ORIGINS` to the deployed app origin.

## Visual table exchange and WhatsApp

The exchange panel displays the live 50-table map. A family verifies its booking reference and contact number, clicks an occupied table, reviews the family/occupancy/temperature/accessibility preview, and submits a request. The database creates a pending exchange and a private WhatsApp notification queue entry in one transaction. The receiving family follows the request-reference link and must verify its own booking reference and phone before accepting or declining. The URL contains no booking IDs, phone numbers, or family data.

The receiving family's acceptance locks and revalidates both bookings and tables, verifies individual guest records, side separation, table capacity, and accessible seating, then moves both families' real seat assignments atomically. It records seat labels and exchange history and queues separate confirmation messages for both families. The real-time Supabase subscription refreshes the 2D and mapped 3D views.

WhatsApp is **not active until a backend and Meta credentials/templates are configured**. Set `VITE_WHATSAPP_API_URL` to the backend URL in the frontend. Set the following only in the FastAPI process environment, never in `VITE_*` variables:

- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `ALLOWED_ORIGINS`, `FRONTEND_PUBLIC_URL`
- `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`
- `WHATSAPP_TEMPLATE_EXCHANGE_REQUEST`, `WHATSAPP_TEMPLATE_EXCHANGE_DECLINED`, `WHATSAPP_TEMPLATE_EXCHANGE_CONFIRMED`
- Optional `WHATSAPP_TEMPLATE_LANGUAGE` (default `en`) and `WHATSAPP_GRAPH_VERSION` (default `v23.0`)

Create and get Meta approval for three templates whose body placeholders are, in order: request `[recipient family, requester family, requester table, recipient table, exchange reference, secure portal URL]`; decline `[requester family, recipient family, reference, secure portal URL]`; confirmation `[family, new table, actual seat labels, secure portal URL]`. The backend sends only approved template messages. Booking contact numbers must include an international `+` country code. Configure the Meta webhook URL as `https://<backend>/whatsapp/webhook`; GET verification uses the verify token, and POST callbacks are checked against the Meta app-secret HMAC signature. Delivery callbacks update notification logs.

If the backend is absent or not configured, the request remains pending in Supabase and the UI explicitly reports that WhatsApp was not sent. Admins can inspect pending/failed notification logs, dispatch pending messages, and retry failed messages from the dashboard. Apply the visual/WhatsApp exchange migration before enabling this flow.

## What is and is not automated

- Temperature zones start at Stage 24°C, Middle 31°C, and Last 20°C. Readings and thresholds are editable in Admin. The `source` field is ready for sensor ingestion, but no sensor hardware/API is configured.
- Exchange requests use the visual map and do not accept manually entered table IDs or seat numbers. WhatsApp delivery depends on the configured Meta Cloud API credentials/templates and backend; portal acceptance is required and WhatsApp message delivery does not itself accept an exchange.
- QR passes resolve the guest's current seat at verification time, including after an exchange. Families can reload updated passes using their booking code and phone.
- Grandparent comfort, temperature, wheelchair seating, family grouping, added requirements, and admin-managed separation/comfort rules are stored with bookings. Accessibility is not asserted until the real hall is measured and configured.
- The GLB viewer, orbit camera, object-name table mapping, temperature heatmap, table selection, and verified-route markers are ready for the actual uploaded model.

Deploy the Vite frontend and FastAPI service separately. Apply both additive migrations to Supabase before enabling the enhanced booking and exchange features.
