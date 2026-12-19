import React, { Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "@supabase/supabase-js";
import { QRCodeSVG } from "qrcode.react";
import { COUNTRY_CODES } from "./countryCodes.js";
import { awsEnabled, awsApi, awsHandleCallback, awsLogin, awsIdToken } from "./awsAdapter.js";
const HallGlbViewer = lazy(() => import("./components/HallGlbViewer.jsx"));
const SeatPovViewer = lazy(() => import("./components/SeatPovViewer.jsx"));
const VenueOperations = lazy(() => import("./components/VenueOperations.jsx"));

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.trim();
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim();
const SOLVER_URL = import.meta.env.VITE_SOLVER_URL?.trim();
const WHATSAPP_API_URL = import.meta.env.VITE_WHATSAPP_API_URL?.trim();
const HALL_GLB_URL = import.meta.env.VITE_HALL_GLB_URL?.trim() || "/banquet_hall_deck2_wooden_floor.glb";
const isConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const db = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const TABLES = Array.from({ length: 50 }, (_, i) => i + 1);
const SEATING_ROWS = "ABCDE".split("");
const PHONE_PATTERN = /^[+0-9 ()-]{7,25}$/;
const two = (n) => String(n).padStart(2, "0");
const sid = (n) => `T${two(Math.floor(n / 100))}-S${two(n % 100)}`;
const parseSeatLabel = (label) => {
  const match = /^T(\d{2})-S(\d{2})$/.exec(String(label || "").trim());
  return match ? Number(match[1]) * 100 + Number(match[2]) : null;
};
const combinePhone = (countryCode, rawPhone) => {
  const trimmed = String(rawPhone || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("+")) return trimmed;
  return `${countryCode} ${trimmed}`.trim();
};
const syncGuestList = (current, count) => Array.from({ length: count }, (_, i) => current[i] || { name: "", age: "" });
const C = { free: "#2e7d4f", taken: "#b3261e", mine: "#d4a938", off: "#9a9590" };
const connectionErrorMessage = (error) => {
  const detail = error?.message || String(error || "");
  if (/failed to fetch|fetch failed|networkerror|dns|name does not exist|name not resolved/i.test(detail)) {
    return "Database connection failed. The configured Supabase URL may be incorrect, deleted, paused, or unreachable. Check VITE_SUPABASE_URL in .env and your internet/DNS settings.";
  }
  return detail || "Database connection failed.";
};
const tableWeatherReport = (tableId, baseTemperature = 24) => {
  const localId = tableId <= 25 ? tableId : tableId - 25;
  const row = Math.floor((localId - 1) / 5);
  const column = (localId - 1) % 5;
  const corner = (row === 0 || row === 4) && (column === 0 || column === 4);
  const middle = row >= 1 && row <= 3 && column >= 1 && column <= 3;
  const variation = ((((tableId * 7) % 11) - 5) / 10);
  const temperature = corner
    ? baseTemperature - 2.5 + variation
    : middle
      ? baseTemperature + variation * 0.5
      : baseTemperature + 0.8 + variation;
  const conditions = ["Mostly clear", "Partly cloudy", "Clear", "Light breeze"];
  return {
    temperature: Number(temperature.toFixed(1)),
    condition: conditions[tableId % conditions.length],
    classification: corner ? "Cool" : middle ? "Medium" : "Moderate",
  };
};
const blank = {
  family: "", rep: "", phoneCountry: "+91", phone: "", side: "Bride", people: 2,
  grandparents_seating: false, wheelchair_required: false,
  temperature_preference: "none", family_grouping: "together", additional_requirements: "",
};

function SeatTable({ table, state, onSeat, selected, onFocus, onView, config, zone, heatmap, comfort, tableReport, isWrongSide, isLocked }) {
  const temperatureColor = heatmap && zone ? ` heat-${zone.id}` : "";
  const sideName = table <= 25 ? "Bride" : "Groom";
  return (
    <section className={`seat-table${selected ? " is-focused" : ""}${isWrongSide ? " is-wrong-side" : ""}${isLocked ? " is-locked" : ""}${temperatureColor}${comfort ? ` comfort-${comfort}` : ""}`}>
      <button
        className="table-label"
        type="button"
        onClick={() => { onFocus(); onView(table); }}
        title={`View Table ${two(table)} in 3D (${sideName} side)${isLocked ? " · Locked" : ""}${isWrongSide ? " · Switch side to book" : ""}`}
        aria-label={`View table ${two(table)} (${sideName} side)${config?.step_free_route ? ", accessible route" : ""}`}
      >
        <span>{isLocked ? "🔒" : config?.step_free_route && config?.circulation_clearance_cm >= 90 ? "♿" : "Table"}</span>{two(table)}
      </button>
      {tableReport && <b className={`table-temperature ${tableReport.classification.toLowerCase()}`}>{tableReport.temperature.toFixed(1)}°C</b>}
      {comfort && <b className={`table-comfort-tag ${comfort}`}>{comfort === "warm" ? "Warm" : "Cool"}</b>}
      <div className="seat-orbit">
        {Array.from({ length: 8 }, (_, i) => {
          const number = table * 100 + i + 1;
          const seatState = state(number);
          const accessible = config?.accessible_seat_numbers?.includes(i + 1);
          const angle = (i * Math.PI) / 4 - Math.PI / 2;
          return (
            <button
              key={number}
              type="button"
              className={`seat ${seatState}${accessible ? " accessible-seat" : ""}`}
              style={{ left: `${50 + Math.cos(angle) * 39}%`, top: `${50 + Math.sin(angle) * 39}%` }}
              aria-label={`${sid(number)} ${seatState}${accessible ? ", accessible seat" : ""}${isWrongSide ? ` (${sideName} side)` : ""}`}
              title={`${sid(number)} · ${seatState}${accessible ? " · wheelchair accessible" : ""}${isWrongSide ? ` · ${sideName} side only` : ""}`}
              onClick={() => { onFocus(); onSeat(number); }}
            >
              {accessible ? "♿" : i + 1}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function SetupRequired() {
  return (
    <main>
      <style>{CSS}</style>
      <header>
        <h1>Wedding RSVP</h1>
      </header>
      <section className="card setup-card">
        <h2>Database setup required</h2>
        <p>Create a <b>.env</b> file in the project folder and add your Supabase project values:</p>
        <pre>{`VITE_SUPABASE_URL=https://your-project.supabase.co\nVITE_SUPABASE_ANON_KEY=your-publishable-or-anon-key`}</pre>
        <p>Then run <b>npm run dev</b> again. For a new Supabase project, run <b>schema.sql</b> and the additive migration in <b>supabase/migrations</b>. On an existing project, run only the migration.</p>
      </section>
    </main>
  );
}

function App() {
  const [seats, setSeats] = useState([]);
  const [tables, setTables] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [tableConfig, setTableConfig] = useState([]);
  const [zones, setZones] = useState([]);
  const [guestRows, setGuestRows] = useState([]);
  const [bookingPreferences, setBookingPreferences] = useState([]);
  const [familyConstraints, setFamilyConstraints] = useState([]);
  const [exchangeRequests, setExchangeRequests] = useState([]);
  const [exchangeHistory, setExchangeHistory] = useState([]);
  const [whatsappNotifications, setWhatsappNotifications] = useState([]);
  const [proposals, setProposals] = useState([]);
  const [featureSetupError, setFeatureSetupError] = useState("");
  const [admin, setAdmin] = useState(false);
  const [authUser, setAuthUser] = useState(null);
  const [showPassword, setShowPassword] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const [view, setView] = useState("book");
  const [form, setForm] = useState(blank);
  const [guests, setGuests] = useState(() => syncGuestList([], blank.people));
  const [tableUncleFamilies, setTableUncleFamilies] = useState([]);
  const [show3dHall, setShow3dHall] = useState(false);
  const [glbBlockedMsg, setGlbBlockedMsg] = useState("");
  const [picked, setPicked] = useState([]);
  const [open, setOpen] = useState(1);
  const [edit, setEdit] = useState(null);
  const [consentToMove, setConsentToMove] = useState(false);
  const [done, setDone] = useState(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [formError, setFormError] = useState("");
  const [msg, setMsg] = useState("");
  const [q, setQ] = useState("");
  const [login, setLogin] = useState({ email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [heatmap, setHeatmap] = useState(false);
  const [selectedSeatView, setSelectedSeatView] = useState(null);
  const [exchangeAuth, setExchangeAuth] = useState({ phoneCountry: "+91", code: "", phone: "" });
  const [exchangeLookupMode, setExchangeLookupMode] = useState("code");
  const [exchangeBooking, setExchangeBooking] = useState(null);
  const [exchangeSelectedTable, setExchangeSelectedTable] = useState(null);
  const [exchangePreview, setExchangePreview] = useState(null);
  const [exchangeBusy, setExchangeBusy] = useState(false);
  const [showExchangeTables, setShowExchangeTables] = useState(false);
  const [showExchangeWhatsApp, setShowExchangeWhatsApp] = useState(false);
  const [linkedExchangeRef] = useState(() => new URLSearchParams(window.location.search).get("exchange") || "");
  const [exchangeInbox, setExchangeInbox] = useState([]);
  const [exchangePasses, setExchangePasses] = useState([]);
  const [solverForm, setSolverForm] = useState({
    family: "", rep: "", phone: "", side: "Bride", people: 2,
    grandparents_seating: false, wheelchair_required: false,
    temperature_preference: "none", family_grouping: "together", additional_requirements: "",
  });
  const [solverOptions, setSolverOptions] = useState([]);
  const [solverBusy, setSolverBusy] = useState(false);
  const [solverMessage, setSolverMessage] = useState("");
  const [constraintForm, setConstraintForm] = useState({ constraint_type: "separate_families", family_a: "", family_b: "" });
  const [verifyResult, setVerifyResult] = useState(null);
  const [verificationToken, setVerificationToken] = useState("");
  const [awsStatus, setAwsStatus] = useState(null);
  const [venueWeather, setVenueWeather] = useState(null);
  const [venueWeatherStatus, setVenueWeatherStatus] = useState("");

  const load = async () => {
    try {
      if (awsEnabled()) {
        await awsHandleCallback();
        setAwsStatus(await awsApi.status().catch((error) => ({ error: error.message })));
        return;
      }
      const [s, t, a, config, zoneRows, userResult, uncleRows] = await Promise.all([
        db.from("seats").select(),
        db.from("tables").select().order("id"),
        db.rpc("is_admin"),
        db.from("hall_table_config").select().order("table_id"),
        db.from("temperature_zones").select().order("id"),
        db.auth.getUser(),
        db.rpc("get_table_uncle_families"),
      ]);
      setAuthUser(userResult?.data?.user || null);
      setTableUncleFamilies(uncleRows?.error ? [] : uncleRows?.data || []);
      if (s.error || t.error) {
        const databaseError = s.error || t.error;
        const missingTable = /could not find the table|schema cache|relation .* does not exist/i.test(databaseError?.message || "");
        const permissionDenied = databaseError?.code === "42501" || /permission denied/i.test(databaseError?.message || "");
        setMsg(missingTable
          ? "Database setup is incomplete: required Supabase tables are missing. Apply schema.sql and the seating migrations in the Supabase SQL Editor, then wait for the schema cache to reload."
          : permissionDenied
            ? "Database Data API permissions are missing (42501). Run supabase/migrations/20261219140000_data_api_grants_and_auth.sql in the Supabase SQL Editor, then refresh."
            : connectionErrorMessage(databaseError) || "Could not load the hall. Check your connection and refresh.");
        return;
      }
      setSeats(s.data || []);
      setTables(t.data || []);
      setAdmin(!!a.data);
      if (config.error || zoneRows.error) {
        setFeatureSetupError("Apply the seating enhancements migration to enable temperature, accessibility, exchanges, passes, and 3D mapping.");
        setTableConfig([]);
        setZones([]);
      } else {
        setFeatureSetupError("");
        setTableConfig(config.data || []);
        setZones(zoneRows.data || []);
      }
      if (a.error) {
        setMsg(connectionErrorMessage(a.error));
        return;
      }
      if (a.data && (config.error || zoneRows.error)) {
        const { data: bookingsOnly, error } = await db.from("bookings").select().order("created_at");
        if (error) {
          setMsg(connectionErrorMessage(error));
          return;
        }
        setBookings(bookingsOnly || []);
      } else if (a.data) {
        const [b, guests, preferences, constraints, exchanges, history, savedProposals, notifications] = await Promise.all([
          db.from("bookings").select().order("created_at"),
          db.from("individual_guests").select().order("booking_id").order("ordinal"),
          db.from("booking_preferences").select(),
          db.from("family_constraints").select().order("created_at"),
          db.from("exchange_requests").select().order("created_at", { ascending: false }),
          db.from("exchange_history").select().order("completed_at", { ascending: false }),
          db.from("seating_proposals").select().order("created_at", { ascending: false }),
          db.from("whatsapp_notifications").select().order("created_at", { ascending: false }),
        ]);
        const failure = [b, guests, preferences, constraints, exchanges, history, savedProposals, notifications].find((result) => result.error);
        if (failure) {
          setMsg(connectionErrorMessage(failure.error));
          return;
        }
        setBookings(b.data || []);
        setGuestRows(guests.data || []);
        setBookingPreferences(preferences.data || []);
        setFamilyConstraints(constraints.data || []);
        setExchangeRequests(exchanges.data || []);
        setExchangeHistory(history.data || []);
        setProposals(savedProposals.data || []);
        setWhatsappNotifications(notifications.data || []);
      } else {
        setBookings([]);
      }
    } catch (error) {
      setMsg(connectionErrorMessage(error));
    }
  };
  useEffect(() => {
    if (awsEnabled()) {
      awsHandleCallback().then(load).catch((error) => setMsg(connectionErrorMessage(error)));
      return undefined;
    }
    load().catch((error) => setMsg(connectionErrorMessage(error)));
    const { data: authListener } = db.auth.onAuthStateChange((_event, session) => {
      setAuthUser(session?.user || null);
      load().catch((error) => setMsg(connectionErrorMessage(error)));
    });
    const ch = db.channel("hall").on("postgres_changes", { event: "*", schema: "public" }, load).subscribe((s) => s === "SUBSCRIBED" && load());
    const token = new URLSearchParams(window.location.search).get("verify");
    if (token) {
      db.rpc("verify_seating_pass", { p_token: token }).then(({ data, error }) => {
        if (error) setMsg(connectionErrorMessage(error));
        else setVerifyResult(data || { valid: false });
      });
    }
    return () => {
      authListener?.subscription?.unsubscribe();
      db.removeChannel(ch);
    };
  }, []);

  useEffect(() => {
    if (!GOOGLE_MAPS_API_KEY || !db) return;
    db.from("venue_operations").select("config").eq("id", 1).maybeSingle().then(({ data }) => {
      const venue = data?.config;
      if (!venue?.latitude || !venue?.longitude) return;
      fetch(`https://weather.googleapis.com/v1/currentConditions:lookup?location.latitude=${encodeURIComponent(venue.latitude)}&location.longitude=${encodeURIComponent(venue.longitude)}&key=${encodeURIComponent(GOOGLE_MAPS_API_KEY)}`)
        .then(async (response) => {
          const payload = await response.json();
          if (!response.ok) throw new Error(payload?.error?.message || "Could not load venue weather.");
          setVenueWeather(payload);
        })
        .catch((error) => setVenueWeatherStatus(error.message));
    });
  }, []);

  useEffect(() => {
    if (!selectedSeatView) return;
    requestAnimationFrame(() => document.querySelector(".seat-pov-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [selectedSeatView]);

  const taken = new Map(seats.map((s) => [s.table_id * 100 + s.seat, s.booking_id]));
  const locked = (t) => {
    const r = tables[t - 1];
    return r?.locked && !edit && (r.locked_for || "").toLowerCase() !== form.family.trim().toLowerCase();
  };
  const configFor = (tableId) => tableConfig.find((row) => row.table_id === tableId);
  const zoneFor = (tableId) => zones.find((zone) => zone.id === configFor(tableId)?.zone_id);
  const tableZoneFor = (tableId) => {
    const configured = zoneFor(tableId);
    if (configured && Number.isFinite(Number(configured.temperature_c))) return configured;
    const report = tableWeatherReport(tableId, 24);
    return { id: `estimated-${tableId}`, label: `${report.classification} · Estimated`, temperature_c: report.temperature, warning_threshold_c: 30 };
  };
  const chairNameForTable = (tableId, seatNumber = 1) => {
    const mappedChair = Object.entries(configFor(tableId)?.glb_seat_objects || {}).find(([seat]) => Number(seat) === Number(seatNumber))?.[1];
    if (mappedChair && /^Table_[LR]\d+_Chair_\d+$/.test(mappedChair)) return mappedChair;
    const sideIndex = tableId <= 25 ? tableId - 1 : tableId - 26;
    const side = tableId <= 25 ? "L" : "R";
    const row = Math.floor(sideIndex / 5);
    const column = (sideIndex % 5) + 1;
    return `Table_${side}${(row + 1) * 10 + column}_Chair_${seatNumber}`;
  };
  const openTableView = (tableId, seatNumber = 1) => {
    setOpen(tableId);
    const allowedMap = done ? allowedDoneChairs : (allSeatsChosen ? allowedRsvpChairs : allowedVerifiedChairs);
    if (!admin && !allowedMap) {
      setFormError(`Select all ${form.people} seat(s) on the 2D hall map first to unlock the 3D GLB view.`);
      return;
    }
    const mappedChair = Object.entries(configFor(tableId)?.glb_seat_objects || {}).find(([seat]) => Number(seat) === Number(seatNumber))?.[1];
    const targetChair = mappedChair && /^Table_[LR]\d+_Chair_\d+$/.test(mappedChair) ? mappedChair : chairNameForTable(tableId, seatNumber);
    if (!admin && allowedMap && !allowedMap[targetChair]) {
      setGlbBlockedMsg("You can only view and click the chairs you selected or booked.");
      return;
    }
    setGlbBlockedMsg("");
    setSelectedSeatView({
      tableId,
      seatNumber,
      objectName: targetChair,
      label: `Table ${two(tableId)} · Chair ${seatNumber}`,
    });
  };
  let venueComfortConfig = {};
  try {
    venueComfortConfig = JSON.parse(localStorage.getItem("shaadiverse_venue_operations") || "{}");
  } catch {
    venueComfortConfig = {};
  }
  const comfortFor = (tableId) => {
    if (venueComfortConfig.warmTables?.includes(tableId)) return "warm";
    if (venueComfortConfig.coldTables?.includes(tableId)) return "cold";
    return null;
  };
  const wrongSide = (t) => (form.side === "Bride") !== t <= 25;
  const verifiedSeatIds = (exchangeBooking?.seats || []).map(parseSeatLabel).filter(Boolean);
  const hasUncleInBooking = guests.some((g) => g.age !== "" && Number(g.age) > 40);
  const uncleConflict = (t) => {
    const myFamily = form.family.trim().toLowerCase();
    return tableUncleFamilies.some((row) => row.table_id === t && row.family.trim().toLowerCase() !== myFamily);
  };
  const state = (n) => {
    if (picked.includes(n) || verifiedSeatIds.includes(n)) return "mine";
    if (taken.has(n) && taken.get(n) !== edit) return "taken";
    const t = Math.floor(n / 100);
    return locked(t) || wrongSide(t) || uncleConflict(t) ? "off" : "free";
  };
  // Drop selections that someone else took or that became locked
  const valid = picked.filter((n) => { const t = Math.floor(n / 100); return (!taken.has(n) || taken.get(n) === edit) && !locked(t) && !wrongSide(t) && !uncleConflict(t); });
  const allSeatsChosen = valid.length === +form.people && +form.people > 0;
  const buildAllowedChairs = (seatCodes) => {
    const map = {};
    seatCodes.forEach((code) => {
      const tableId = Math.floor(code / 100);
      const seatNumber = code % 100;
      const chairName = chairNameForTable(tableId, seatNumber);
      map[chairName] = { tableId, seatNumber };
    });
    return map;
  };
  const allowedRsvpChairs = allSeatsChosen ? buildAllowedChairs(valid) : null;
  const allowedVerifiedChairs = verifiedSeatIds.length ? buildAllowedChairs(verifiedSeatIds) : null;
  const doneSeatCodes = done
    ? (done.passes?.length ? done.passes.map((p) => p.table_id * 100 + p.seat) : done.seats || [])
    : [];
  const allowedDoneChairs = doneSeatCodes.length ? buildAllowedChairs(doneSeatCodes) : null;
  const accessibleSelected = valid.some((n) => {
    const config = configFor(Math.floor(n / 100));
    return config?.step_free_route && config.circulation_clearance_cm >= 90 && config.accessible_seat_numbers?.includes(n % 100);
  });
  const focusedZone = tableZoneFor(open);
  const focusedTableConfig = configFor(open);
  const isTemperatureWarning = (zone) => zone && (
    zone.temperature_c >= zone.warning_threshold_c
    || (form.temperature_preference === "cooler" && zone.temperature_c >= 30)
    || (form.temperature_preference === "warmer" && zone.temperature_c <= 20)
  );
  const selectedWarningZones = [...new Set(valid.map((seat) => zoneFor(Math.floor(seat / 100))?.id).filter(Boolean))]
    .map((zoneId) => zones.find((zone) => zone.id === zoneId))
    .filter(isTemperatureWarning);
  const temperatureWarning = isTemperatureWarning(focusedZone) || selectedWarningZones.length > 0;
  const toggle = (n) => {
    setMsg("");
    setFormError("");
    setGlbBlockedMsg("");
    const t = Math.floor(n / 100);
    if (picked.includes(n)) return setPicked(picked.filter((x) => x !== n));
    if (taken.has(n) && taken.get(n) !== edit) {
      return setFormError(`Seat ${sid(n)} is already reserved. Please choose an available seat.`);
    }
    if (wrongSide(t)) {
      const targetSide = t <= 25 ? "Bride" : "Groom";
      return setFormError(`Table T${two(t)} is on the ${targetSide} side. Switch Side to "${targetSide}" to book here.`);
    }
    if (locked(t)) {
      return setFormError(`Table T${two(t)} is currently reserved/locked. Please choose another table.`);
    }
    if (uncleConflict(t)) {
      return setFormError(`Table T${two(t)} already has an uncle (age > 40) from another family. Two uncles from different families cannot sit at the same table.`);
    }
    if (form.grandparents_seating && configFor(t)?.draft_exposed) {
      return setFormError(`Table T${two(t)} is draught-exposed. Choose a sheltered table away from draughts for grandparent comfort.`);
    }
    if (valid.length >= +form.people) return setFormError(`You have chosen all ${form.people} seats. Tap a selected seat to release it.`);
    setPicked([...valid, n]);
  };
  const switchSide = (nextSide) => {
    setForm((current) => ({ ...current, side: nextSide }));
    setPicked([]);
    setShow3dHall(false);
    setOpen(nextSide === "Bride" ? 1 : 26);
    setFormError("");
  };
  const set = (k) => (e) => {
    const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    setFormError("");
    if (k === "side") return switchSide(value);
    if (k === "people") {
      const count = Math.max(1, Math.min(50, Number(e.target.value) || 1));
      setForm((current) => ({ ...current, people: count }));
      setGuests((current) => syncGuestList(current, count));
      setPicked([]);
      setShow3dHall(false);
      return;
    }
    setForm((current) => ({ ...current, [k]: value }));
  };
  const updateGuest = (index, field, value) => {
    setFormError("");
    setGuests((current) => current.map((guest, i) => (i === index ? { ...guest, [field]: value } : guest)));
  };
  const clearForm = () => {
    setForm(blank);
    setGuests(syncGuestList([], blank.people));
    setPicked([]);
    setShow3dHall(false);
    setGlbBlockedMsg("");
    setEdit(null);
    setConsentToMove(false);
    setFormError("");
  };
  const reset = () => {
    clearForm();
    setMsg("");
  };

  const confirm = async () => {
    setFormError("");
    setMsg("");
    if (!form.family.trim()) {
      const errorText = "Enter your family name to continue.";
      setFormError(errorText);
      return;
    }
    if (!form.rep.trim()) {
      const errorText = "Enter the representative's name to continue.";
      setFormError(errorText);
      return;
    }
    const submittedPhone = combinePhone(form.phoneCountry, form.phone);
    if (!PHONE_PATTERN.test(submittedPhone)) {
      const errorText = "Enter a valid contact number (7–25 characters with country code).";
      setFormError(errorText);
      return;
    }
    const submittedPeople = Number(form.people) || valid.length;
    const guestList = syncGuestList(guests, submittedPeople);
    for (let i = 0; i < guestList.length; i += 1) {
      if (!guestList[i].name.trim()) {
        setFormError(`Enter the name for Guest ${i + 1}.`);
        return;
      }
      const ageNum = Number(guestList[i].age);
      if (guestList[i].age === "" || !Number.isInteger(ageNum) || ageNum < 0 || ageNum > 120) {
        setFormError(`Enter a valid age (0–120) for ${guestList[i].name.trim() || `Guest ${i + 1}`}.`);
        return;
      }
    }
    if (valid.length !== +form.people) {
      const errorText = `Choose ${form.people} seat${+form.people === 1 ? "" : "s"} (${valid.length} chosen).`;
      setFormError(errorText);
      return;
    }
    if (form.wheelchair_required && !accessibleSelected) {
      const errorText = "Select at least one verified accessible seat (♿) with a step-free route and 90 cm clearance.";
      setFormError(errorText);
      return;
    }
    const submittedSeats = [...valid];
    setBusy(true);
    const { data, error } = await db.rpc("save_booking", {
      p_family: form.family.trim(),
      p_rep: form.rep.trim(),
      p_phone: submittedPhone,
      p_side: form.side,
      p_seats: submittedSeats,
      p_id: edit,
      p_guest_names: guestList.map((g) => g.name.trim()),
      p_guest_ages: guestList.map((g) => Number(g.age)),
      p_preferences: {
        grandparents_seating: form.grandparents_seating,
        wheelchair_required: form.wheelchair_required,
        temperature_preference: form.temperature_preference,
        family_grouping: form.family_grouping,
        additional_requirements: form.additional_requirements,
      },
      p_move_consent: consentToMove,
    });
    setBusy(false);
    if (error) {
      const detail = /could not find the function|schema cache|relation .* does not exist/i.test(error.message || "")
        ? "Database setup is incomplete: apply schema.sql and all migrations in supabase/migrations/ in the Supabase SQL Editor, then refresh."
        : error.message;
      setFormError(detail);
      setMsg(detail);
      return load();
    }
    if (!edit) {
      setDone({ ...data, phone: data?.phone || submittedPhone, seats: submittedSeats, passes: [] });
      setCopiedCode(false);
      setMsg("RSVP confirmed! Save your booking verification code and contact number below.");
      clearForm();
      window.scrollTo({ top: 0, behavior: "smooth" });
      const { data: passes, error: passError } = await db.rpc("get_booking_passes", { p_code: data.code, p_phone: submittedPhone });
      setDone((current) => (current ? { ...current, passes: passError ? [] : passes || [] } : current));
      if (passError) setMsg(`RSVP confirmed (${data.code}). Digital passes could not be loaded yet: ${passError.message}`);
    } else {
      setMsg(`Booking ${data?.code || ""} updated.`);
      clearForm();
      setView("admin");
    }
    await load();
  };
  const copyBookingCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setMsg(`Your booking verification code is: ${code}`);
    }
  };
  const openBookingLookup = async (code, phone) => {
    setDone(null);
    setExchangeAuth({ phoneCountry: "+91", code: code || "", phone: phone || "" });
    setExchangeLookupMode("code");
    setShowExchangeTables(true);
    window.setTimeout(() => {
      document.querySelector(".exchange-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };
  const seatsOf = (id) => seats.filter((s) => s.booking_id === id).map((s) => s.table_id * 100 + s.seat).sort((a, b) => a - b);
  const startEdit = (b) => {
    const s = seatsOf(b.id);
    const preference = bookingPreferences.find((row) => row.booking_id === b.id) || {};
    const existingGuests = guestRows.filter((g) => g.booking_id === b.id).sort((a, c) => a.ordinal - c.ordinal);
    setForm({ ...blank, ...b, ...preference, people: s.length });
    setGuests(syncGuestList(existingGuests.map((g) => ({ name: g.display_name || "", age: g.age ?? "" })), s.length));
    setPicked(s);
    setEdit(b.id);
    setConsentToMove(false);
    setOpen(Math.floor(s[0] / 100) || 1);
    setView("book");
  };
  const run = async (p) => {
    const { error } = await p;
    setMsg(error ? error.message : "");
    if (!error) await load();
  };
  const getPasses = async (code, phone) => {
    const { data, error } = await db.rpc("get_booking_passes", { p_code: code, p_phone: phone });
    if (error) {
      setMsg(error.message);
      return [];
    }
    return data || [];
  };
  const notifyExchange = async (requestReference) => {
    if (!WHATSAPP_API_URL) {
      return "Request saved as pending, but WhatsApp was not sent: configure VITE_WHATSAPP_API_URL and the secured WhatsApp backend.";
    }
    try {
      const response = await fetch(`${WHATSAPP_API_URL.replace(/\/$/, "")}/whatsapp/exchanges/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_reference: requestReference,
          booking_code: exchangeAuth.code.trim(),
          phone: exchangeAuth.phone.trim(),
        }),
      });
      const result = await response.json();
      if (!response.ok) return `Exchange saved, but WhatsApp was not sent: ${result.detail || response.statusText}`;
      if (result.notifications?.some((notification) => notification.status === "failed")) {
        return "Exchange saved, but WhatsApp delivery failed. Admins can inspect and retry it from the notification queue.";
      }
      if (!result.notifications?.length) {
        return "Exchange saved, but no pending WhatsApp notification was claimed. Check the admin notification queue.";
      }
      return "Exchange request saved and WhatsApp notification sent.";
    } catch (error) {
      return `Exchange saved, but WhatsApp could not be reached: ${error.message}`;
    }
  };
  const checkExchangeInbox = async (bookingCode = exchangeAuth.code) => {
    const { data, error } = await db.rpc("read_exchange_requests", {
      p_booking_code: bookingCode,
      p_phone: exchangeAuth.phone,
    });
    if (error) {
      setMsg(error.message);
      return;
    }
    setExchangeInbox(data || []);
    if ((data || []).some((request) => request.status === "completed")) {
      const { data: passes, error: passError } = await db.rpc("get_booking_passes", {
        p_code: bookingCode,
        p_phone: exchangeAuth.phone,
      });
      if (passError) setMsg(`Exchange completed; updated seating passes could not be loaded: ${passError.message}`);
      else setExchangePasses(passes || []);
    }
  };
  const authenticateExchangeBooking = async () => {
    const cleanPhone = combinePhone(exchangeAuth.phoneCountry, exchangeAuth.phone);
    const cleanCode = exchangeAuth.code.trim().toUpperCase();
    if (cleanPhone.replace(/\D/g, "").length < 7) {
      return setMsg("Enter your verified contact / WhatsApp number (at least 7 digits).");
    }
    if (exchangeLookupMode === "code" && !cleanCode) {
      return setMsg("Enter your one-time booking verification code (e.g. WED-XXXXXXXX).");
    }
    setExchangeBusy(true);
    let data;
    let error;
    if (exchangeLookupMode === "code" && cleanCode) {
      const response = await db.rpc("get_exchange_booking", { p_booking_code: cleanCode, p_phone: cleanPhone });
      data = response.data ? { ...response.data, booking_code: cleanCode } : null;
      error = response.error;
    } else {
      const response = await db.rpc("get_exchange_booking_by_phone", { p_phone: cleanPhone });
      data = response.data;
      error = response.error;
    }
    setExchangeBusy(false);
    if (error) {
      setExchangeBooking(null);
      setMsg(error.message);
      return;
    }
    const verifiedCode = data.booking_code || cleanCode;
    setExchangeAuth((current) => ({ ...current, code: verifiedCode, phone: cleanPhone }));
    setExchangeBooking(data);
    setExchangePreview(null);
    setShowExchangeTables(true);
    setShowExchangeWhatsApp(false);
    setMsg(`Booking verified for ${data.family} (${verifiedCode}). Your booked seats are highlighted in gold on the map.`);
    await checkExchangeInbox(verifiedCode);
    setExchangePasses(await getPasses(verifiedCode, cleanPhone));
    if (exchangeSelectedTable) {
      const { data: preview, error: previewError } = await db.rpc("preview_table_exchange", {
        p_booking_code: verifiedCode,
        p_phone: cleanPhone,
        p_target_table: exchangeSelectedTable,
      });
      if (previewError) setMsg(previewError.message);
      else setExchangePreview(preview);
    }
  };
  const selectExchangeTable = async (tableId) => {
    if (!counts[tableId - 1]) {
      setExchangeSelectedTable(null);
      setExchangePreview(null);
      setShowExchangeWhatsApp(false);
      setMsg(`Table T${two(tableId)} is not booked. Requests are available only for booked tables.`);
      return;
    }
    setExchangeSelectedTable(tableId);
    setExchangePreview(null);
    setShowExchangeWhatsApp(false);
    if (!exchangeBooking) {
      setMsg("Choose Request for this table, then enter your WhatsApp number.");
      return;
    }
    setExchangeBusy(true);
    const { data, error } = await db.rpc("preview_table_exchange", {
      p_booking_code: exchangeAuth.code.trim(),
      p_phone: exchangeAuth.phone.trim(),
      p_target_table: tableId,
    });
    setExchangeBusy(false);
    if (error) {
      setMsg(error.message);
      return;
    }
    setExchangePreview(data);
    setMsg("");
  };
  useEffect(() => {
    if (!exchangeBooking || !exchangeAuth.code.trim() || exchangeAuth.phone.replace(/\D/g, "").length < 7) return undefined;
    const timer = window.setInterval(checkExchangeInbox, 15000);
    return () => window.clearInterval(timer);
  }, [exchangeBooking, exchangeAuth.code, exchangeAuth.phone]);
  const sendExchangeRequest = async () => {
    if (!exchangePreview?.eligible || !exchangeSelectedTable) return setMsg("Select an eligible occupied table on the seating map.");
    setExchangeBusy(true);
    const { data, error } = await db.rpc("create_table_exchange_request", {
      p_requester_code: exchangeAuth.code,
      p_phone: exchangeAuth.phone,
      p_target_table: exchangeSelectedTable,
      p_suggested_tables: [],
    });
    if (error) {
      setExchangeBusy(false);
      setMsg(error.message);
      return;
    }
    const notificationStatus = await notifyExchange(data.request_reference);
    setExchangeBusy(false);
    setMsg(`${notificationStatus} Request reference: ${data.request_reference}. No seating changes until the other family accepts.`);
    await checkExchangeInbox();
  };
  const respondExchange = async (request, accept) => {
    setExchangeBusy(true);
    const { data, error } = await db.rpc("respond_table_exchange", {
      p_booking_code: exchangeAuth.code,
      p_phone: exchangeAuth.phone,
      p_request_reference: request.request_reference,
      p_accept: accept,
      p_alternative_table_id: null,
    });
    if (error) {
      setExchangeBusy(false);
      setMsg(error.message);
      return;
    }
    setMsg(accept ? "Exchange completed atomically." : "Exchange declined; no seats changed.");
    setExchangeBusy(false);
    await checkExchangeInbox();
    if (data?.status === "completed") {
      setExchangePasses(await getPasses(exchangeAuth.code, exchangeAuth.phone));
      await authenticateExchangeBooking();
    }
    await load();
  };
  const retryWhatsappNotification = async (notificationId) => {
    if (!WHATSAPP_API_URL) return setMsg("WhatsApp retry is unavailable: configure the secure backend URL.");
    const { data: sessionData, error: sessionError } = await db.auth.getSession();
    if (sessionError || !sessionData.session) return setMsg(sessionError?.message || "Sign in as an administrator to retry notifications.");
    const response = await fetch(`${WHATSAPP_API_URL.replace(/\/$/, "")}/whatsapp/admin/retry`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionData.session.access_token}`,
      },
      body: JSON.stringify({ notification_id: notificationId }),
    });
    const result = await response.json();
    if (!response.ok) {
      setMsg(result.detail || "WhatsApp notification retry failed.");
      return;
    }
    setMsg(result.status === "sent" ? "WhatsApp message submitted to Meta." : `Notification retry status: ${result.status}`);
    await load();
  };
  const dispatchPendingWhatsapp = async () => {
    if (!WHATSAPP_API_URL) return setMsg("WhatsApp dispatch is unavailable: configure the secure backend URL.");
    const { data: sessionData, error: sessionError } = await db.auth.getSession();
    if (sessionError || !sessionData.session) return setMsg(sessionError?.message || "Sign in as an administrator to dispatch pending notifications.");
    const response = await fetch(`${WHATSAPP_API_URL.replace(/\/$/, "")}/whatsapp/admin/dispatch-pending`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
    });
    const result = await response.json();
    if (!response.ok) {
      setMsg(result.detail || "Pending WhatsApp dispatch failed.");
      return;
    }
    setMsg(result.message);
    await load();
  };
  const solveLastMinute = async () => {
    if (!SOLVER_URL) return setSolverMessage("Set VITE_SOLVER_URL to the deployed FastAPI solver URL.");
    if (Number(solverForm.people) > 8 || Number(solverForm.people) < 1) {
      return setSolverMessage("The optimizer places one new family of 1–8 guests at a single table.");
    }
    const names = Array.from({ length: Number(solverForm.people) }, (_, index) => `Guest ${index + 1}`);
    const { data: sessionData, error: sessionError } = await db.auth.getSession();
    if (sessionError || !sessionData.session) return setSolverMessage(sessionError?.message || "Sign in again to use the seating optimizer.");
    setSolverBusy(true);
    setSolverMessage("");
    const normalizeFamily = (name) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    const familyRules = familyConstraints.filter((constraint) => constraint.enabled);
    const matchingRule = (type) => familyRules.some((constraint) => constraint.constraint_type === type && normalizeFamily(constraint.family_a) === normalizeFamily(solverForm.family));
    const familyByTable = TABLES.map((tableId) => ({
      id: tableId,
      side: tableId <= 25 ? "Bride" : "Groom",
      zone_id: configFor(tableId)?.zone_id || "middle",
      temperature_c: zoneFor(tableId)?.temperature_c ?? 24,
      available_seats: Math.max(0, 8 - counts[tableId - 1]),
      available_seat_numbers: Array.from({ length: 8 }, (_, index) => index + 1)
        .filter((seatNumber) => !taken.has(tableId * 100 + seatNumber)),
      locked: tables[tableId - 1]?.locked || false,
      locked_for: tables[tableId - 1]?.locked_for || null,
      accessible_seat_numbers: configFor(tableId)?.accessible_seat_numbers || [],
      step_free_route: configFor(tableId)?.step_free_route || false,
      circulation_clearance_cm: configFor(tableId)?.circulation_clearance_cm || 0,
      sheltered: configFor(tableId)?.sheltered || false,
      draft_exposed: configFor(tableId)?.draft_exposed || false,
      distance_from_entry: configFor(tableId)?.distance_from_entry || 0,
      occupied_families: bookings.filter((booking) => seatsOf(booking.id).some((seat) => Math.floor(seat / 100) === tableId)).map((booking) => booking.family),
      occupied_guest_names: guestRows.filter((guest) => seats.some((seat) => seat.guest_id === guest.id && seat.table_id === tableId)).map((guest) => guest.display_name),
    }));
    let response;
    try {
      response = await fetch(`${SOLVER_URL.replace(/\/$/, "")}/solve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          booking: {
            family: solverForm.family,
            rep: solverForm.rep,
            phone: solverForm.phone,
            side: solverForm.side,
            guest_names: names,
            preferences: {
              grandparents_seating: solverForm.grandparents_seating || matchingRule("grandparent_priority"),
              wheelchair_required: solverForm.wheelchair_required,
              temperature_preference: solverForm.temperature_preference,
              family_grouping: solverForm.family_grouping === "together" || matchingRule("prefer_together") ? "together" : "flexible",
              avoid_draughts: matchingRule("draught_avoidance") || solverForm.grandparents_seating,
            },
          },
          tables: familyByTable,
          separate_families: familyRules.filter((constraint) => constraint.constraint_type === "separate_families"),
          separate_guests: familyRules.filter((constraint) => constraint.constraint_type === "separate_guests"),
        }),
      });
    } catch (error) {
      setSolverBusy(false);
      setSolverMessage(`Could not reach the optimizer: ${error.message}`);
      return;
    }
    let result;
    try {
      result = await response.json();
    } catch (error) {
      setSolverBusy(false);
      setSolverMessage(`The optimizer returned an unreadable response: ${error.message}`);
      return;
    }
    setSolverBusy(false);
    if (!response.ok) return setSolverMessage(result.detail || "The optimizer could not produce a seating proposal.");
    setSolverOptions(result.assignments.map((assignment) => ({ ...assignment, booking: result.new_booking })));
    if (!result.assignments.length) setSolverMessage("The optimizer returned no valid seating proposals.");
  };
  const saveProposal = async (option) => {
    const booking = {
      ...option.booking,
      seats: option.seats,
      preferences: { ...option.booking.preferences, additional_requirements: solverForm.additional_requirements },
    };
    const { error } = await db.rpc("store_seating_proposal", {
      p_proposal: { assignments: [option], new_booking: booking },
    });
    if (error) {
      setSolverMessage(error.message);
      return;
    }
    setSolverMessage("Proposal saved. Approve it below to create the booking; no existing booking was moved.");
    setSolverOptions([]);
    await load();
  };
  const updateTableConfig = async (tableId, patch) => {
    const { error } = await db.from("hall_table_config").update({ ...patch, updated_at: new Date().toISOString() }).eq("table_id", tableId);
    if (error) setMsg(error.message);
    else {
      setMsg(`Table ${two(tableId)} mapping saved.`);
      await load();
    }
  };
  const updateZoneTemperature = async (zoneId, temperature) => {
    const value = Number(temperature);
    if (!Number.isFinite(value) || value < -10 || value > 60) return setMsg("Temperature must be between -10°C and 60°C.");
    const { error } = await db.from("temperature_zones").update({ temperature_c: value, source: "manual", updated_at: new Date().toISOString() }).eq("id", zoneId);
    if (error) setMsg(error.message);
    else await load();
  };
  const addFamilyConstraint = async () => {
    const { error } = await db.from("family_constraints").insert(constraintForm);
    if (error) setMsg(error.message);
    else {
      setConstraintForm({ ...constraintForm, family_a: "", family_b: "" });
      await load();
    }
  };
  const verifyPass = async () => {
    const { data, error } = await db.rpc("verify_seating_pass", { p_token: verificationToken.trim() });
    if (error) setMsg(error.message);
    else setVerifyResult(data || { valid: false });
  };
  const exportCsv = () => {
    const cell = (v) => `"${String(v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
    const rows = [["Booking ID", "Family", "Representative", "Contact", "Side", "People", "Tables", "Seats", "Temperature preference", "Grandparent seating", "Wheelchair required"],
      ...bookings.map((b) => {
        const s = seatsOf(b.id);
        const pref = bookingPreferences.find((row) => row.booking_id === b.id) || {};
        return [b.code, b.family, b.rep, b.phone, b.side, s.length,
          [...new Set(s.map((n) => Math.floor(n / 100)))].join(" "), s.map(sid).join(" "),
          pref.temperature_preference || "none", !!pref.grandparents_seating, !!pref.wheelchair_required];
      })];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    a.download = "wedding-rsvp.csv"; a.click();
  };

  const counts = TABLES.map((t) => seats.filter((s) => s.table_id === t).length);
  const bySide = (bride) => seats.filter((s) => (s.table_id <= 25) === bride).length;
  const stats = [["Total capacity", 400], ["Total tables", 50], ["Confirmed guests", seats.length], ["Remaining seats", 400 - seats.length],
    ["Available tables", counts.filter((c, i) => !c && !tables[i]?.locked).length], ["Full tables", counts.filter((c) => c === 8).length],
    ["Partly filled", counts.filter((c) => c > 0 && c < 8).length], ["Bride side", bySide(true)], ["Groom side", bySide(false)]];

  return (
    <main>
      <style>{CSS}</style>
      <header>
        <span className="header-mark" aria-hidden="true">✦</span>
        <h1>Reserve your seat at our wedding</h1>
        <p className="header-subtitle">A day to celebrate, a place for everyone we love</p>
        <nav>
          <button className={view === "book" ? "nav-active" : ""} onClick={() => { setView("book"); setDone(null); reset(); }}>RSVP</button>
          <button className={view === "admin" ? "nav-active" : ""} onClick={() => { setLogin({ email: "", password: "" }); setAuthMessage(""); setShowPassword(false); setView("admin"); }}>Admin</button>
          {awsEnabled() && <button onClick={awsLogin}>{awsIdToken() ? "AWS account" : "Sign in with AWS"}</button>}
        </nav>
      </header>
      {awsEnabled() && <p className="setup-notice" role="status">
        AWS backend enabled. {awsStatus?.authenticated ? "Cognito authenticated." : "Sign in to access protected AWS routes."} {awsStatus?.error || ""}
      </p>}
      {msg && <p className="msg" role="alert">{msg}</p>}
      {featureSetupError && <p className="setup-notice" role="status">{featureSetupError} Existing RSVP data and seat selection remain available.</p>}
      {verifyResult && (
        <section className={`card verification-card${verifyResult.valid ? " valid-pass" : " invalid-pass"}`}>
          <h2>{verifyResult.valid ? "Verified seating pass" : "Pass not valid"}</h2>
          {verifyResult.valid && <>
            <p><b>{verifyResult.guest_name}</b> · {verifyResult.family}</p>
            <p>{verifyResult.booking_code} · {verifyResult.side} side · {verifyResult.seat_label}</p>
          </>}
        </section>
      )}

      {view === "book" && done && (
        <section className="card confirmation-card">
          <div className="confirmation-badge" aria-hidden="true">✓</div>
          <p className="eyebrow">Booking Confirmed</p>
          <h2>Your RSVP is confirmed</h2>
          <p className="one-time-warning" role="status">
            <strong>One-Time Code (like an OTP):</strong> Copy and save this verification code now. For security, it is shown only once and will not be displayed again after you leave this screen.
          </p>
          <div className="verification-summary">
            <div>
              <span>Booking verification code</span>
              <p className="code">{done.code}</p>
              <button type="button" className="secondary-button" onClick={() => copyBookingCode(done.code)}>
                {copiedCode ? "Copied ✓" : "Copy code"}
              </button>
            </div>
            <div>
              <span>Verified contact number</span>
              <p className="verified-phone">{done.phone}</p>
              <small>Used to verify passes &amp; exchanges</small>
            </div>
          </div>
          <div className="confirmation-details">
            {[["Family", done.family], ["Representative", done.rep], ["Side", done.side], ["Guests", done.seats.length],
              ["Tables", [...new Set(done.seats.map((n) => "Table " + two(Math.floor(n / 100))))].join(", ")], ["Seats", done.seats.map(sid).join(", ")]]
              .map(([k, v]) => <div key={k}><span>{k}</span><strong>{v}</strong></div>)}
          </div>
          {done.passes?.length > 0 && <div className="pass-grid">
            {done.passes.map((pass) => <article className="pass-card" key={pass.pass_token}>
              <QRCodeSVG value={`${window.location.origin}/?verify=${pass.pass_token}`} size={116} level="M" />
              <strong>{pass.guest_name}</strong>
              <span>{pass.seat_label}</span>
            </article>)}
          </div>}
          {done.passes?.length === 0 && <p className="small-note">Use your booking code ({done.code}) and contact number ({done.phone}) below to reload your QR seating passes.</p>}
          <div className="glb-gated-panel confirmed-3d-panel">
            <h3>Your 3D Seating View</h3>
            <p className="small-note">Orbit around the hall to inspect your confirmed table, or click one of your highlighted chairs below to see the 3D view from your seat. Other chairs cannot be selected.</p>
            <div className="row">
              {doneSeatCodes.map((code) => (
                <button key={code} type="button" className="secondary-button" onClick={() => openTableView(Math.floor(code / 100), code % 100)}>
                  View {sid(code)} from chair
                </button>
              ))}
            </div>
            {glbBlockedMsg && <p className="inline-error" role="alert">{glbBlockedMsg}</p>}
            {selectedSeatView && (
              <div className="seat-pov-panel">
                <div className="seat-pov-heading">
                  <h3>View from {selectedSeatView.label}</h3>
                  <button type="button" className="secondary-button" onClick={() => setSelectedSeatView(null)}>Close chair view</button>
                </div>
                <Suspense fallback={<p className="glb-status">Loading chair-level 3D view…</p>}>
                  <SeatPovViewer src="/banquet_hall_viewer.html" chairName={selectedSeatView.objectName} />
                </Suspense>
              </div>
            )}
            {HALL_GLB_URL && (
              <Suspense fallback={<p className="glb-viewer-message">Loading 3D banquet hall…</p>}>
                <HallGlbViewer
                  src={HALL_GLB_URL}
                  tableConfig={tableConfig}
                  zones={zones}
                  heatmap={heatmap}
                  allowedChairs={allowedDoneChairs}
                  onSelect={(tableId) => setOpen(tableId)}
                  onSeatSelect={(tableId, seatNumber) => openTableView(tableId, seatNumber)}
                  onBlockedClick={() => setGlbBlockedMsg("You can orbit around the hall, but only your booked chairs can be clicked.")}
                />
              </Suspense>
            )}
          </div>
          <div className="confirmation-actions">
            <button type="button" onClick={() => window.print()}>Print or save as PDF</button>
            <button type="button" className="secondary-button" onClick={() => openBookingLookup(done.code, done.phone)}>Manage / exchange booking</button>
            <button type="button" className="secondary-button" onClick={() => { setDone(null); setSelectedSeatView(null); setGlbBlockedMsg(""); setMsg(""); }}>New RSVP</button>
          </div>
        </section>
      )}

      {view === "book" && !done && <>
        <section className="booking-panel">
          <div className="booking-heading">
            <p className="eyebrow">A seat saved just for you</p>
            <h2>Choose your seats</h2>
            <p>Pick a side, tell us how many are joining, then select your seats below.</p>
          </div>
          <div className="booking-fields">
            <label>Family name
              <input placeholder="e.g. Sharma" value={form.family} onChange={set("family")} />
            </label>
            <label>Representative
              <input placeholder="Your name" value={form.rep} onChange={set("rep")} />
            </label>
            <label>Contact number
              <div className="phone-input-group">
                <select aria-label="Country dial code" value={form.phoneCountry} onChange={set("phoneCountry")}>
                  {COUNTRY_CODES.map((c) => <option key={`${c.iso}-${c.code}`} value={c.code}>{c.name} ({c.code})</option>)}
                </select>
                <input placeholder="Phone number" type="tel" value={form.phone} onChange={set("phone")} />
              </div>
            </label>
            <label>Side
              <select aria-label="Side" value={form.side} onChange={set("side")}><option>Bride</option><option>Groom</option></select>
            </label>
            <label>Guests
              <input type="number" min="1" max="50" value={form.people} onChange={set("people")} />
            </label>
          </div>
          <section className="guest-editor">
            <h3>Guest members (Name &amp; Age)</h3>
            <p className="small-note">Saved to the database. Guests over age 40 follow the uncle seating rule: two uncles from different families cannot sit at the same table, while uncles from the same family can.</p>
            <div className="guest-members-grid">
              {syncGuestList(guests, Number(form.people) || 1).map((guest, index) => {
                const isUncleAge = guest.age !== "" && Number(guest.age) > 40;
                return (
                  <div className="guest-member-row" key={index}>
                    <label>Guest {index + 1} name
                      <input placeholder={`Guest ${index + 1} full name`} value={guest.name} onChange={(e) => updateGuest(index, "name", e.target.value)} />
                    </label>
                    <label>Age
                      <input type="number" min="0" max="120" placeholder="Age" value={guest.age} onChange={(e) => updateGuest(index, "age", e.target.value)} />
                    </label>
                    {isUncleAge && <span className="uncle-badge">Uncle rule (40+)</span>}
                  </div>
                );
              })}
            </div>
            <h3>Seating needs</h3>
            <div className="preference-grid">
              <label className="check-label"><input type="checkbox" checked={form.grandparents_seating} onChange={set("grandparents_seating")} /> Grandparent comfort seating</label>
              <label className="check-label"><input type="checkbox" checked={form.wheelchair_required} onChange={set("wheelchair_required")} /> Wheelchair-accessible seat</label>
              <label>Temperature preference
                <select value={form.temperature_preference} onChange={set("temperature_preference")}>
                  <option value="none">No preference</option><option value="cooler">Prefer cooler</option>
                  <option value="neutral">Prefer moderate</option><option value="warmer">Prefer warmer</option>
                </select>
              </label>
              <label>Family seating
                <select value={form.family_grouping} onChange={set("family_grouping")}>
                  <option value="together">Keep family together</option><option value="flexible">Flexible</option>
                </select>
              </label>
              <label className="requirements-label">Additional seating requirements
                <textarea maxLength="1000" value={form.additional_requirements} onChange={set("additional_requirements")} placeholder="Share any other seating requirements" />
              </label>
            </div>
            {edit && <label className="check-label consent-label">
              <input type="checkbox" checked={consentToMove} onChange={(event) => setConsentToMove(event.target.checked)} />
              I have the family's consent to change its confirmed seat assignment.
            </label>}
          </section>
        </section>
        <section className="seating-card">
          <div className="side-switcher" role="group" aria-label="Choose wedding side">
            <button type="button" className={form.side === "Bride" ? "active" : ""} onClick={() => switchSide("Bride")}>
              Bride Side <span>Tables T01–T25</span>
            </button>
            <button type="button" className={form.side === "Groom" ? "active" : ""} onClick={() => switchSide("Groom")}>
              Groom Side <span>Tables T26–T50</span>
            </button>
          </div>
          <div className="seat-legend">
            <span><i className="legend-dot free" />Available</span>
            <span><i className="legend-dot taken" />Reserved</span>
            <span><i className="legend-dot mine" />Your selection</span>
            <span><i className="legend-dot off" />Other side / locked</span>
            <span><i className="legend-dot accessible-legend" />Accessible</span>
            <button type="button" className="heatmap-toggle" onClick={() => setHeatmap((value) => !value)}>{heatmap ? "Hide temperature map" : "Show temperature map"}</button>
          </div>
          {selectedSeatView && <div className="seat-pov-panel">
            <div className="seat-pov-heading">
              <h3>View from {selectedSeatView.label}</h3>
              <button type="button" className="secondary-button" onClick={() => setSelectedSeatView(null)}>Close table view</button>
            </div>
            {venueWeatherStatus && <p className="temperature-warning" role="alert">{venueWeatherStatus}</p>}
            {(() => {
              const report = tableWeatherReport(open, Number(venueWeather?.temperature?.degrees) || 24);
              return (
                <div className="table-weather-report">
                  <strong>Table {two(open)} · {report.condition}</strong>
                  <b>{report.temperature.toFixed(1)} °C</b>
                  <span>{report.classification} table temperature · simulated per-table report</span>
                  <span>{report.classification === "Cool" ? "Corner location: cooler than the hall centre." : report.classification === "Medium" ? "Centre location: medium/moderate temperature." : "Outer or intermediate location: moderate temperature variation."}</span>
                  {venueWeather && <span>Venue weather: {venueWeather.temperature?.degrees ?? "—"} °C · Wind {venueWeather.wind?.speed?.value ?? "—"} km/h</span>}
                </div>
              );
            })()}
            <Suspense fallback={<p className="glb-status">Loading table-level view…</p>}>
              <SeatPovViewer src="/banquet_hall_viewer.html" chairName={selectedSeatView.objectName} />
            </Suspense>
          </div>}
          <aside className="focused-table-info">
            <strong>Table {two(open)} ({open <= 25 ? "Bride" : "Groom"} side)</strong>
            {focusedZone ? <>
              <span>{focusedZone.label}: {focusedZone.temperature_c}°C</span>
              {temperatureWarning && <b className="temperature-warning">
                Temperature warning before booking: {[...new Set([...(isTemperatureWarning(focusedZone) ? [focusedZone.label] : []), ...selectedWarningZones.map((zone) => zone.label)])].join(", ")} may not suit the selected preference.
              </b>}
              <span>{focusedTableConfig?.step_free_route && focusedTableConfig.circulation_clearance_cm >= 90 ? "Verified step-free route and circulation clearance" : "No verified accessible route recorded"}</span>
            </> : <span>Table temperatures are estimated when no configured zone is available.</span>}
            <button type="button" className="secondary-button" disabled={!allSeatsChosen && !verifiedSeatIds.length} onClick={() => setShow3dHall((v) => !v)}>
              {show3dHall ? "Hide 3D hall view" : allSeatsChosen || verifiedSeatIds.length ? "Open 3D hall view (your seats only)" : `Select all ${form.people} seats to unlock 3D view`}
            </button>
          </aside>
          {(allSeatsChosen || verifiedSeatIds.length > 0) && show3dHall && (
            <div className="glb-gated-panel">
              <p className="small-note">3D Hall View unlocked for your {allSeatsChosen ? "selected" : "booked"} seats only. Click only your highlighted chairs in the 3D model (or use the buttons below):</p>
              <div className="row">
                {(allSeatsChosen ? valid : verifiedSeatIds).map((code) => (
                  <button key={code} type="button" className="secondary-button" onClick={() => openTableView(Math.floor(code / 100), code % 100)}>
                    View {sid(code)} in 3D
                  </button>
                ))}
              </div>
              {glbBlockedMsg && <p className="inline-error" role="alert">{glbBlockedMsg}</p>}
              {HALL_GLB_URL && (
                <Suspense fallback={<p className="glb-viewer-message">Loading 3D banquet hall…</p>}>
                  <HallGlbViewer
                    src={HALL_GLB_URL}
                    tableConfig={tableConfig}
                    zones={zones}
                    heatmap={heatmap}
                    allowedChairs={allowedRsvpChairs || allowedVerifiedChairs}
                    onSelect={(tableId) => setOpen(tableId)}
                    onSeatSelect={(tableId, seatNumber) => openTableView(tableId, seatNumber)}
                    onBlockedClick={() => setGlbBlockedMsg("Only the chairs you selected/booked can be clicked in the 3D hall.")}
                  />
                </Suspense>
              )}
            </div>
          )}
          <div className="seating-scroll">
            <div className="seating-map">
              <div className="section-head">
                <span className="section-name bride-name">Bride side (T01–T25)</span>
                <span className="aisle-spacer" aria-hidden="true" />
                <span className="section-name groom-name">Groom side (T26–T50)</span>
              </div>
              <div className="stage">
                <span className="stage-kicker">THE WEDDING</span>
                <strong>All eyes this way</strong>
                <span className="stage-flourish" aria-hidden="true">✦</span>
              </div>
              <div className="table-rows">
                {SEATING_ROWS.map((row, index) => {
                  const brideTables = Array.from({ length: 5 }, (_, i) => index * 5 + i + 1).filter((tableId) => tableId <= 25);
                  const groomTables = Array.from({ length: 5 }, (_, i) => 26 + index * 5 + i).filter((tableId) => tableId <= 50);
                  return (
                    <div className="seat-row" key={row}>
                      <span className="row-label" aria-label={`Row ${row}`}>{row}</span>
                      <div className="side-seats bride-seats">
                        {brideTables.map((table) => (
                          <SeatTable key={table} table={table} state={state} onSeat={toggle} selected={open === table} onFocus={() => setOpen(table)} onView={openTableView} config={configFor(table)} zone={zoneFor(table)} heatmap={heatmap} comfort={comfortFor(table)} tableReport={tableWeatherReport(table, Number(venueWeather?.temperature?.degrees) || 24)} isWrongSide={wrongSide(table)} isLocked={locked(table)} />
                        ))}
                      </div>
                      <div className="center-aisle" aria-hidden="true" />
                      <div className="side-seats groom-seats">
                        {groomTables.map((table) => (
                          <SeatTable key={table} table={table} state={state} onSeat={toggle} selected={open === table} onFocus={() => setOpen(table)} onView={openTableView} config={configFor(table)} zone={zoneFor(table)} heatmap={heatmap} comfort={comfortFor(table)} tableReport={tableWeatherReport(table, Number(venueWeather?.temperature?.degrees) || 24)} isWrongSide={wrongSide(table)} isLocked={locked(table)} />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="stage-front" aria-hidden="true" />
            </div>
          </div>
          {formError && <p className="inline-error" role="alert">{formError}</p>}
          <div className="seat-summary">
            <p><strong>{valid.length} of {form.people}</strong> seats selected ({form.side} side){valid.length ? ` · ${valid.map(sid).join(", ")}` : ""}</p>
            {form.wheelchair_required && !accessibleSelected && <p className="temperature-warning">Choose a verified accessible seat (♿) to continue.</p>}
            <button className="confirm-button" disabled={busy} onClick={confirm}>{busy ? "Saving..." : edit ? "Save changes" : "Confirm RSVP"}</button>
          </div>
        </section>
        <section className="card exchange-panel">
          <h2>Verify booking, QR passes &amp; table exchange</h2>
          <p>Verify your booking using your auto-generated booking code (<code>WED-…</code>) and contact number, or phone number alone, to reload QR seating passes or request a table exchange from the 50-table map.</p>
          <div className="lookup-box">
            <div className="lookup-mode" role="group" aria-label="Booking verification method">
              <button type="button" className={exchangeLookupMode === "phone" ? "active" : ""} onClick={() => setExchangeLookupMode("phone")}>By contact number</button>
              <button type="button" className={exchangeLookupMode === "code" ? "active" : ""} onClick={() => setExchangeLookupMode("code")}>By booking code + phone</button>
            </div>
            <div className="exchange-fields">
              {exchangeLookupMode === "code" && (
                <label>One-time booking verification code
                  <input value={exchangeAuth.code} onChange={(event) => setExchangeAuth({ ...exchangeAuth, code: event.target.value.toUpperCase() })} placeholder="WED-XXXXXXXX" />
                </label>
              )}
              <label>Verified contact / WhatsApp number
                <div className="phone-input-group">
                  <select aria-label="Country dial code" value={exchangeAuth.phoneCountry} onChange={(event) => setExchangeAuth({ ...exchangeAuth, phoneCountry: event.target.value })}>
                    {COUNTRY_CODES.map((c) => <option key={`${c.iso}-${c.code}`} value={c.code}>{c.name} ({c.code})</option>)}
                  </select>
                  <input type="tel" value={exchangeAuth.phone} onChange={(event) => setExchangeAuth({ ...exchangeAuth, phone: event.target.value })} placeholder="Phone number" />
                </div>
              </label>
            </div>
            <div className="row">
              <button type="button" disabled={exchangeBusy} onClick={authenticateExchangeBooking}>
                {exchangeBusy ? "Verifying..." : "Verify my booking"}
              </button>
              <button type="button" className="secondary-button" onClick={() => setShowExchangeTables((visible) => !visible)}>
                {showExchangeTables ? "Hide exchange map" : "Show 50-table map"}
              </button>
              {exchangeBooking && <button type="button" className="secondary-button" disabled={exchangeBusy} onClick={() => checkExchangeInbox(exchangeAuth.code)}>Refresh inbox</button>}
              {exchangeBooking && <button type="button" className="secondary-button" onClick={async () => setExchangePasses(await getPasses(exchangeAuth.code, exchangeAuth.phone))}>Reload QR passes</button>}
            </div>
          </div>
          {linkedExchangeRef && <p className="setup-notice">You opened exchange request {linkedExchangeRef}. Verify your booking above to review it securely.</p>}
          {exchangeBooking && <div className="exchange-current-booking">
            <strong>{exchangeBooking.family} ({exchangeAuth.code})</strong>
            <span>Contact: {exchangeAuth.phone}</span>
            <span>Your current table: T{two(exchangeBooking.current_table)}</span>
            <span>{exchangeBooking.guest_count} guests · {exchangeBooking.seats?.join(", ") || "seat numbers unavailable"}</span>
            <span>{exchangeBooking.zone_label || tableZoneFor(exchangeBooking.current_table).label}{exchangeBooking.temperature_c != null ? ` · ${exchangeBooking.temperature_c}°C` : ` · ${tableZoneFor(exchangeBooking.current_table).temperature_c.toFixed(1)}°C`}</span>
            <button type="button" className="secondary-button" onClick={() => { setShow3dHall(true); document.querySelector(".seating-card")?.scrollIntoView({ behavior: "smooth" }); }}>View my booked seats in 3D</button>
          </div>}
          {showExchangeTables && <div className="exchange-map-shell">
            <div className="exchange-map-legend">
              <span><i className="available" />Available</span><span><i className="occupied" />Occupied</span>
              <span><i className="current" />Your table</span><span>Click a table for details</span>
            </div>
            <div className="exchange-map">
              <div className="exchange-map-row exchange-map-head">
                <span />
                <span className="section-name">Bride side (T01–T25)</span>
                <span />
                <span className="section-name">Groom side (T26–T50)</span>
              </div>
              {SEATING_ROWS.map((row, index) => {
                const brideTables = Array.from({ length: 5 }, (_, i) => index * 5 + i + 1).filter((tableId) => tableId <= 25);
                const groomTables = Array.from({ length: 5 }, (_, i) => 26 + index * 5 + i).filter((tableId) => tableId <= 50);
                return <div className="exchange-map-row" key={row}>
                  <span className="row-label">{row}</span>
                  <div className="exchange-map-side">{brideTables.map((tableId) => {
                    const occupancy = counts[tableId - 1] || 0;
                    const own = exchangeBooking?.current_table === tableId;
                    const selected = exchangeSelectedTable === tableId;
                    const zone = tableZoneFor(tableId);
                    return <button type="button" key={tableId} aria-pressed={selected}
                      className={`exchange-map-table ${own ? "current" : occupancy ? "occupied" : "available"}${selected ? " selected" : ""}`}
                      onClick={() => selectExchangeTable(tableId)}>
                      <strong>T{two(tableId)}</strong><small>{own ? "Your table" : `${occupancy}/8 seats`}</small>
                      <small>{zone.temperature_c.toFixed(1)}°C · {zone.label.split(" · ")[0]}</small>
                    </button>;
                  })}</div>
                  <div className="exchange-map-aisle" aria-hidden="true" />
                  <div className="exchange-map-side">{groomTables.map((tableId) => {
                    const occupancy = counts[tableId - 1] || 0;
                    const own = exchangeBooking?.current_table === tableId;
                    const selected = exchangeSelectedTable === tableId;
                    const zone = tableZoneFor(tableId);
                    return <button type="button" key={tableId} aria-pressed={selected}
                      className={`exchange-map-table ${own ? "current" : occupancy ? "occupied" : "available"}${selected ? " selected" : ""}`}
                      onClick={() => selectExchangeTable(tableId)}>
                      <strong>T{two(tableId)}</strong><small>{own ? "Your table" : `${occupancy}/8 seats`}</small>
                      <small>{zone.temperature_c.toFixed(1)}°C · {zone.label.split(" · ")[0]}</small>
                    </button>;
                  })}</div>
                </div>;
              })}
            </div>
          </div>}
          {exchangeSelectedTable && <div className="exchange-table-info" aria-live="polite">
            <h3>Table T{two(exchangeSelectedTable)}</h3>
            <p>Occupancy: {counts[exchangeSelectedTable - 1] || 0}/8 · Available seats: {8 - (counts[exchangeSelectedTable - 1] || 0)}</p>
            <p>Temperature: {tableZoneFor(exchangeSelectedTable).label} · {tableZoneFor(exchangeSelectedTable).temperature_c.toFixed(1)}°C</p>
            {!exchangeBooking && exchangeSelectedTable !== exchangeBooking?.current_table && !showExchangeWhatsApp &&
              <button type="button" onClick={() => setShowExchangeWhatsApp(true)}>Request T{two(exchangeSelectedTable)}</button>}
            {!exchangeBooking && showExchangeWhatsApp && <div className="exchange-fields">
              <label>WhatsApp number for this request
                <input type="tel" value={exchangeAuth.phone} onChange={(event) => setExchangeAuth({ ...exchangeAuth, phone: event.target.value })} placeholder="+91..." />
              </label>
              <button type="button" disabled={exchangeBusy} onClick={authenticateExchangeBooking}>
                {exchangeBusy ? "Checking..." : "Continue with WhatsApp"}
              </button>
            </div>}
            {exchangeBooking && exchangeSelectedTable === exchangeBooking.current_table && <p>This is your current table, not a destination.</p>}
            {exchangeBusy && <p>Checking this table...</p>}
            {exchangePreview && <>
              <p>Your current table: T{two(exchangePreview.requester_table)} · Requested table: T{two(exchangePreview.target_table)}</p>
              <p>Other family: {exchangePreview.target_family || "No other family assigned"} · {exchangePreview.target_guest_count || 0} guests</p>
              {exchangePreview.proposed_requester_seats?.length > 0 && <p>Your proposed seats: {exchangePreview.proposed_requester_seats.join(", ")}</p>}
              {exchangePreview.proposed_target_seats?.length > 0 && <p>Other family's proposed seats: {exchangePreview.proposed_target_seats.join(", ")}</p>}
              {exchangePreview.temperature_warning && <p className="temperature-warning">{exchangePreview.temperature_warning}</p>}
              <p>{exchangePreview.eligible ? "Eligible for a direct table exchange, pending the other family's consent." : exchangePreview.reason}</p>
              <button disabled={!exchangePreview.eligible || exchangeBusy} onClick={sendExchangeRequest}>
                {exchangeBusy ? "Submitting..." : `Request T${two(exchangeSelectedTable)}`}
              </button>
            </>}
          </div>}
          {exchangeInbox.map((request) => <article className="exchange-request" key={request.request_reference}>
            <p><b>{request.status.toUpperCase()}</b> · {request.requester_family} requests T{two(request.requester_table)} ↔ T{two(request.target_table)}
              {request.status === "completed" && ` · now T${two(request.requester_new_table)} / T${two(request.target_new_table)}`}
            </p>
            <p>Request reference: {request.request_reference} · {request.is_recipient ? "This request is for your family." : "You requested this exchange."}</p>
            {request.status === "pending" && <button className="secondary-button" onClick={() => {
              if (exchangeBooking) selectExchangeTable(request.is_recipient ? request.requester_table : request.target_table);
              else setMsg("Verify your booking to view the exchange tables.");
            }}>View tables on map</button>}
            {request.is_recipient && request.status === "pending" && <div className="row">
              <button disabled={exchangeBusy} onClick={() => respondExchange(request, true)}>Accept direct table exchange</button>
              <button disabled={exchangeBusy} onClick={() => respondExchange(request, false)}>Decline</button>
            </div>}
          </article>)}
          {exchangePasses.length > 0 && <div className="pass-grid">
            {exchangePasses.map((pass) => <article className="pass-card" key={pass.pass_token}>
              <QRCodeSVG value={`${window.location.origin}/?verify=${pass.pass_token}`} size={100} level="M" />
              <strong>{pass.guest_name}</strong><span>{pass.seat_label}</span>
            </article>)}
          </div>}
        </section>
      </>}

      {view === "admin" && !admin && (
        <section className="card auth-card">
          {!authUser ? <form className="auth-form" autoComplete="off" onSubmit={async (e) => {
            e.preventDefault();
            setAuthMessage("");
            setMsg("");
            if (!login.email.trim() || !login.password) {
              return setAuthMessage("Enter admin email and password.");
            }
            const { error } = await db.auth.signInWithPassword({ email: login.email.trim(), password: login.password });
            if (error) {
              setAuthMessage("Invalid credentials or unauthorized access");
              return;
            }
            const { data: isAdminUser } = await db.rpc("is_admin");
            if (!isAdminUser) {
              await db.auth.signOut();
              setAuthMessage("Invalid credentials or unauthorized access");
              return;
            }
            setLogin({ email: "", password: "" });
            await load();
          }}>
            <h2>Admin login</h2>
            <p className="small-note">Authorized administrator access only.</p>
            <input type="email" name="admin_email_entry" placeholder="Enter admin email" value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} autoComplete="off" />
            <div className="password-input-group">
              <input type={showPassword ? "text" : "password"} name="admin_pass_entry" placeholder="Enter password" autoComplete="new-password" value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} />
              <button type="button" className="secondary-button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"}>
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            {authMessage && <p className="setup-notice" role="status">{authMessage}</p>}
            <button type="submit">Login</button>
            <button type="button" className="secondary-button" onClick={async () => {
              setAuthMessage("");
              if (!login.email.trim()) return setAuthMessage("Enter admin email above first.");
              await db.auth.resetPasswordForEmail(login.email.trim(), { redirectTo: window.location.origin });
              setAuthMessage("If this email is registered, a password reset link has been sent.");
            }}>Forgot password</button>
          </form> : <>
            <h2>Access denied</h2>
            <p>Invalid credentials or unauthorized access.</p>
            <div className="row">
              <button type="button" className="secondary-button" onClick={() => { setLogin({ email: "", password: "" }); run(db.auth.signOut()); }}>Sign out</button>
            </div>
          </>}
        </section>
      )}

      {view === "admin" && admin && <>
        <div className="stats">{stats.map(([k, v]) => <div key={k}><strong>{v}</strong>{k}</div>)}</div>
        <div className="row">
          <input placeholder="Search name, phone or booking ID" value={q} onChange={(e) => setQ(e.target.value)} />
          <button onClick={exportCsv}>Export CSV</button>
          <button onClick={() => { setLogin({ email: "", password: "" }); setShowPassword(false); run(db.auth.signOut()); }}>Sign out</button>
        </div>
        <div className="hall"><table>
          <thead><tr>{["Booking", "Family", "Representative", "Contact", "Side", "Seats", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{bookings.filter((b) => `${b.code} ${b.family} ${b.rep} ${b.phone}`.toLowerCase().includes(q.toLowerCase())).map((b) => (
            <tr key={b.id}><td>{b.code}</td><td>{b.family}</td><td>{b.rep}</td><td>{b.phone}</td><td>{b.side}</td><td>{seatsOf(b.id).map(sid).join(", ")}</td>
              <td><button onClick={() => startEdit(b)}>Edit</button>
                <button onClick={() => window.confirm(`Cancel ${b.code}?`) && run(db.from("bookings").delete().eq("id", b.id))}>Cancel</button></td></tr>
          ))}</tbody>
        </table></div>
        <h2>Table locks</h2>
        <div className="stats">{tables.map((t) => (
          <button key={t.id} onClick={() => {
            const who = t.locked ? null : window.prompt("Reserve for which family? Leave empty to block everyone.");
            if (t.locked || who !== null) run(db.from("tables").update({ locked: !t.locked, locked_for: who?.trim() || null }).eq("id", t.id));
          }}>Table {two(t.id)}: {counts[t.id - 1]}/8 {t.locked ? `🔒 ${t.locked_for || ""}` : ""}</button>
        ))}</div>
        <section className="admin-section">
          <h2>3D hall and GLB mapping</h2>
          <p>The supplied banquet hall model is loaded locally. Map exact GLB node names to the 50 RSVP tables below. The model has 8 chair nodes per table and the RSVP system is configured for 8 seats per table.</p>
          {HALL_GLB_URL ? <Suspense fallback={<p className="glb-viewer-message">Loading GLB integration…</p>}>
              <HallGlbViewer src={HALL_GLB_URL} tableConfig={tableConfig} zones={zones} heatmap={heatmap} onSelect={setOpen} onSeatSelect={(tableId, seatNumber) => openTableView(tableId, seatNumber)} />
            </Suspense> :
            <p className="glb-viewer-message">The supplied hall model URL could not be resolved. Check VITE_HALL_GLB_URL.</p>}
          <div className="focused-table-info">
            <strong>Selected table T{two(open)}</strong>
            <span>{tableZoneFor(open).label} · {tableZoneFor(open).temperature_c.toFixed(1)}°C</span>
            <span>{counts[open - 1]}/8 occupied</span>
            <button type="button" className="heatmap-toggle" onClick={() => setHeatmap((value) => !value)}>{heatmap ? "Hide temperature overlays" : "Show temperature overlays"}</button>
          </div>
          <details>
            <summary>Table object, temperature zone, and verified accessibility mapping</summary>
            <div className="hall"><table className="mapping-table">
              <thead><tr>{["Table", "GLB object name", "GLB seat objects (JSON)", "Zone", "Accessible seats", "Step-free route", "Clearance cm", "Sheltered", "Draught exposed", "Entry distance", "Route notes"].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
              <tbody>{tableConfig.map((config) => <tr key={config.table_id}>
                <td>T{two(config.table_id)}</td>
                <td><input defaultValue={config.glb_object_name || ""} aria-label={`GLB object name for table ${config.table_id}`} onBlur={(event) => updateTableConfig(config.table_id, { glb_object_name: event.target.value.trim() || null })} /></td>
                <td><input defaultValue={JSON.stringify(config.glb_seat_objects || {})} aria-label={`GLB seat object map for table ${config.table_id}`} onBlur={(event) => {
                  try {
                    const mapping = JSON.parse(event.target.value || "{}");
                    if (!mapping || Array.isArray(mapping) || typeof mapping !== "object"
                      || Object.entries(mapping).some(([seatNumber, objectName]) => !/^[1-8]$/.test(seatNumber) || typeof objectName !== "string" || !objectName.trim())
                      || new Set(Object.values(mapping)).size !== Object.keys(mapping).length) {
                      setMsg("Seat object mapping must be a JSON object with unique GLB node names and seat keys 1–8.");
                      return;
                    }
                    updateTableConfig(config.table_id, { glb_seat_objects: mapping });
                  } catch (error) {
                    setMsg(`Invalid GLB seat mapping JSON: ${error.message}`);
                  }
                }} /></td>
                <td><select value={config.zone_id} onChange={(event) => updateTableConfig(config.table_id, { zone_id: event.target.value })}>
                  {zones.map((zone) => <option value={zone.id} key={zone.id}>{zone.label}</option>)}
                </select></td>
                <td><input defaultValue={(config.accessible_seat_numbers || []).join(", ")} aria-label={`Accessible seat numbers for table ${config.table_id}`} placeholder="e.g. 1, 2" onBlur={(event) => {
                  const raw = event.target.value.trim();
                  const values = raw ? raw.split(",").map((value) => Number(value.trim())) : [];
                  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > 8) || new Set(values).size !== values.length) {
                    setMsg("Accessible seat numbers must be unique values from 1 to 8.");
                    return;
                  }
                  updateTableConfig(config.table_id, { accessible_seat_numbers: values });
                }} /></td>
                <td><input type="checkbox" checked={config.step_free_route} aria-label={`Verified step-free route for table ${config.table_id}`} onChange={(event) => updateTableConfig(config.table_id, { step_free_route: event.target.checked })} /></td>
                <td><input type="number" min="0" value={config.circulation_clearance_cm} aria-label={`Circulation clearance for table ${config.table_id}`} onChange={(event) => setTableConfig((current) => current.map((row) => row.table_id === config.table_id ? { ...row, circulation_clearance_cm: event.target.value } : row))} onBlur={(event) => updateTableConfig(config.table_id, { circulation_clearance_cm: Number(event.target.value) || 0 })} /></td>
                <td><input type="checkbox" checked={config.sheltered} aria-label={`Sheltered table ${config.table_id}`} onChange={(event) => updateTableConfig(config.table_id, { sheltered: event.target.checked })} /></td>
                <td><input type="checkbox" checked={config.draft_exposed} aria-label={`Draught exposed table ${config.table_id}`} onChange={(event) => updateTableConfig(config.table_id, { draft_exposed: event.target.checked })} /></td>
                <td><input type="number" min="0" value={config.distance_from_entry} aria-label={`Distance from entry for table ${config.table_id}`} onChange={(event) => setTableConfig((current) => current.map((row) => row.table_id === config.table_id ? { ...row, distance_from_entry: event.target.value } : row))} onBlur={(event) => updateTableConfig(config.table_id, { distance_from_entry: Number(event.target.value) || 0 })} /></td>
                <td><input defaultValue={config.route_description || ""} aria-label={`Route notes for table ${config.table_id}`} onBlur={(event) => updateTableConfig(config.table_id, { route_description: event.target.value.trim() || null })} /></td>
              </tr>)}</tbody>
            </table></div>
            <p className="small-note">Only mark accessibility after physically confirming the seat location, continuous step-free route, and at least 90 cm circulation clearance. No tables are assumed accessible by default.</p>
          </details>
        </section>

        <Suspense fallback={<section className="admin-section"><p>Loading venue tools...</p></section>}>
          <VenueOperations apiKey={GOOGLE_MAPS_API_KEY} db={db} admin />
        </Suspense>

        <section className="admin-section">
          <h2>Temperature zones</h2>
          <p>Manual readings now; the source field is ready for later sensor ingestion.</p>
          <div className="zone-admin-grid">{zones.map((zone) => <article className="zone-admin-card" key={zone.id}>
            <strong>{zone.label}</strong>
            <label>Temperature °C<input type="number" step="0.1" defaultValue={zone.temperature_c} onBlur={(event) => updateZoneTemperature(zone.id, event.target.value)} /></label>
            <label>Warning threshold °C<input type="number" step="0.1" defaultValue={zone.warning_threshold_c} onBlur={async (event) => {
              const threshold = Number(event.target.value);
              if (!Number.isFinite(threshold) || threshold < -10 || threshold > 60) return setMsg("Warning threshold must be between -10°C and 60°C.");
              const { error } = await db.from("temperature_zones").update({ warning_threshold_c: threshold, updated_at: new Date().toISOString() }).eq("id", zone.id);
              if (error) setMsg(error.message);
              else await load();
            }} /></label>
            <span>Reading source: {zone.source}</span>
          </article>)}</div>
        </section>

        <section className="admin-section">
          <h2>Family constraints</h2>
          <div className="constraint-editor">
            <select value={constraintForm.constraint_type} onChange={(event) => setConstraintForm({ ...constraintForm, constraint_type: event.target.value })}>
              <option value="separate_families">Keep two families at separate tables</option>
              <option value="separate_guests">Keep two individual guests at separate tables</option>
              <option value="prefer_together">Prefer family together</option>
              <option value="grandparent_priority">Grandparent comfort priority</option>
              <option value="draught_avoidance">Avoid draughts</option>
            </select>
            <input placeholder={constraintForm.constraint_type === "separate_guests" ? "Guest name" : "Family name"} value={constraintForm.family_a} onChange={(event) => setConstraintForm({ ...constraintForm, family_a: event.target.value })} />
            {(constraintForm.constraint_type === "separate_families" || constraintForm.constraint_type === "separate_guests") && <input placeholder={constraintForm.constraint_type === "separate_guests" ? "Guest to keep separate" : "Family to keep separate"} value={constraintForm.family_b} onChange={(event) => setConstraintForm({ ...constraintForm, family_b: event.target.value })} />}
            <button onClick={addFamilyConstraint}>Add rule</button>
          </div>
          <div className="constraint-list">{familyConstraints.map((constraint) => <div key={constraint.id}>
            <span>{constraint.constraint_type.replaceAll("_", " ")} · {constraint.family_a}{constraint.family_b ? ` / ${constraint.family_b}` : ""}</span>
            <button onClick={() => run(db.from("family_constraints").delete().eq("id", constraint.id))}>Remove</button>
          </div>)}</div>
        </section>

        <section className="admin-section">
          <h2>Last-minute RSVP optimizer</h2>
          <p>Google OR-Tools CP-SAT suggests open seating for a new family only. Existing confirmed bookings are treated as occupied and are never moved by a proposal.</p>
          {!SOLVER_URL && <p className="small-note">Configure and run the FastAPI service, then set <code>VITE_SOLVER_URL</code>.</p>}
          <div className="booking-fields optimizer-fields">
            <label>Family<input value={solverForm.family} onChange={(event) => setSolverForm({ ...solverForm, family: event.target.value })} /></label>
            <label>Representative<input value={solverForm.rep} onChange={(event) => setSolverForm({ ...solverForm, rep: event.target.value })} /></label>
            <label>Phone<input value={solverForm.phone} onChange={(event) => setSolverForm({ ...solverForm, phone: event.target.value })} /></label>
            <label>Wedding side<select value={solverForm.side} onChange={(event) => setSolverForm({ ...solverForm, side: event.target.value })}><option>Bride</option><option>Groom</option></select></label>
            <label>Guest count<input type="number" min="1" max="8" value={solverForm.people} onChange={(event) => {
              const people = Math.max(1, Math.min(8, Number(event.target.value) || 1));
              setSolverForm({ ...solverForm, people });
            }} /></label>
          </div>
          <div className="preference-grid">
            <label className="check-label"><input type="checkbox" checked={solverForm.grandparents_seating} onChange={(event) => setSolverForm({ ...solverForm, grandparents_seating: event.target.checked })} /> Grandparent comfort</label>
            <label className="check-label"><input type="checkbox" checked={solverForm.wheelchair_required} onChange={(event) => setSolverForm({ ...solverForm, wheelchair_required: event.target.checked })} /> Wheelchair seating</label>
            <label>Temperature preference<select value={solverForm.temperature_preference} onChange={(event) => setSolverForm({ ...solverForm, temperature_preference: event.target.value })}>
              <option value="none">No preference</option><option value="cooler">Cooler</option><option value="neutral">Moderate</option><option value="warmer">Warmer</option>
            </select></label>
            <label className="requirements-label">Additional seating requirements<textarea value={solverForm.additional_requirements} onChange={(event) => setSolverForm({ ...solverForm, additional_requirements: event.target.value })} /></label>
          </div>
          <button disabled={solverBusy || !SOLVER_URL} onClick={solveLastMinute}>{solverBusy ? "Optimizing..." : "Generate seating proposals"}</button>
          {solverMessage && <p className="msg" role="status">{solverMessage}</p>}
          <div className="proposal-options">{solverOptions.map((option) => <article className="proposal-card" key={option.table_id}>
            <strong>Table T{two(option.table_id)} · {option.temperature_c}°C · {option.zone_id}</strong>
            <span>{option.seats.map(sid).join(", ")} · score {option.score}</span>
            <button onClick={() => saveProposal(option)}>Save for admin approval</button>
          </article>)}</div>
          <h3>Pending and reviewed proposals</h3>
          <div className="proposal-list">{proposals.map((proposal) => <article key={proposal.id}>
            <div><b>{proposal.status.toUpperCase()}</b> · {proposal.proposal.new_booking?.family || "Proposal"} · {proposal.proposal.new_booking?.seats?.map(sid).join(", ")}</div>
            {proposal.status === "pending" && <div className="row">
              <button onClick={() => run(db.rpc("review_seating_proposal", { p_proposal_id: proposal.id, p_approve: true }))}>Approve and book</button>
              <button onClick={() => run(db.rpc("review_seating_proposal", { p_proposal_id: proposal.id, p_approve: false }))}>Reject</button>
            </div>}
          </article>)}</div>
        </section>

        <section className="admin-section">
          <h2>Exchange requests and history</h2>
          <div className="hall"><table>
            <thead><tr>{["Status", "Requesting family", "Existing family", "Requested table", "Target table", "Alternatives", "Created"].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
            <tbody>{exchangeRequests.map((request) => <tr key={request.id}>
              <td>{request.status}</td>
              <td>{bookings.find((booking) => booking.id === request.requester_booking_id)?.family || "Removed booking"}</td>
              <td>{bookings.find((booking) => booking.id === request.target_booking_id)?.family || "Removed booking"}</td>
              <td>T{two(request.requester_table_id)}</td><td>T{two(request.target_table_id)}</td>
              <td>{(request.suggested_tables || []).map((tableId) => `T${two(tableId)}`).join(", ")}</td><td>{new Date(request.created_at).toLocaleString()}</td>
            </tr>)}</tbody>
          </table></div>
          <h3>Completed exchange history</h3>
          <div className="hall"><table>
            <thead><tr>{["Completed", "Requesting family", "Other family", "Requester table", "Other family table"].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
            <tbody>{exchangeHistory.map((entry) => <tr key={entry.id}>
              <td>{new Date(entry.completed_at).toLocaleString()}</td>
              <td>{bookings.find((booking) => booking.id === entry.requester_booking_id)?.family || "Removed booking"}</td>
              <td>{bookings.find((booking) => booking.id === entry.target_booking_id)?.family || "Removed booking"}</td>
              <td>T{two(entry.requester_new_table)}</td><td>T{two(entry.target_new_table)}</td>
            </tr>)}</tbody>
          </table></div>
          <h3>Table-wise occupancy and accessibility</h3>
          <div className="hall"><table>
            <thead><tr>{["Table", "Side", "Zone", "°C", "Guests", "Families", "Accessible seats", "Step-free / clearance"].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
            <tbody>{TABLES.map((tableId) => {
              const tableFamilies = bookings.filter((booking) => seatsOf(booking.id).some((seat) => Math.floor(seat / 100) === tableId));
              const config = configFor(tableId);
              return <tr key={tableId}>
                <td>T{two(tableId)}</td><td>{tableId <= 25 ? "Bride" : "Groom"}</td><td>{zoneFor(tableId)?.label || "—"}</td>
                <td>{zoneFor(tableId)?.temperature_c ?? "—"}</td><td>{counts[tableId - 1]}/8</td>
                <td>{tableFamilies.map((booking) => booking.family).join(", ") || "—"}</td>
                <td>{(config?.accessible_seat_numbers || []).map((seat) => `S${two(seat)}`).join(", ") || "Not configured"}</td>
                <td>{config?.step_free_route ? `${config.circulation_clearance_cm} cm · ${config.route_description || "route verified"}` : "Not verified"}</td>
              </tr>;
            })}</tbody>
          </table></div>
          <h3>Family report</h3>
          <div className="hall"><table>
            <thead><tr>{["Family", "Side", "Guests", "Seats", "Temperature preference", "Accessibility"].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
            <tbody>{bookings.map((booking) => {
              const preferences = bookingPreferences.find((row) => row.booking_id === booking.id) || {};
              return <tr key={booking.id}><td>{booking.family}</td><td>{booking.side}</td><td>{seatsOf(booking.id).length}</td>
                <td>{seatsOf(booking.id).map(sid).join(", ")}</td>
                <td>{preferences.temperature_preference || "none"}</td><td>{preferences.wheelchair_required ? "Wheelchair requested" : "—"}</td></tr>;
            })}</tbody>
          </table></div>
        </section>
        <section className="admin-section">
          <h2>WhatsApp notification queue</h2>
          <p>Messages are only marked sent after the backend receives a successful response from WhatsApp Cloud API. Failed or pending messages can be reviewed here.</p>
          {!WHATSAPP_API_URL && <p className="setup-notice">WhatsApp backend URL is not configured in this frontend. No messages will be reported as sent.</p>}
          <button disabled={!WHATSAPP_API_URL} onClick={dispatchPendingWhatsapp}>Dispatch pending messages</button>
          <div className="hall"><table>
            <thead><tr>{["Status", "Type", "Exchange reference", "Attempts", "Last update", "Error", ""].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
            <tbody>{whatsappNotifications.map((notification) => <tr key={notification.id}>
              <td>{notification.status}</td><td>{notification.notification_type.replaceAll("_", " ")}</td>
              <td>{notification.request_reference}</td><td>{notification.attempts}</td>
              <td>{new Date(notification.updated_at).toLocaleString()}</td><td>{notification.error_message || "—"}</td>
              <td>{notification.status === "failed" && <button onClick={() => retryWhatsappNotification(notification.id)}>Retry</button>}</td>
            </tr>)}</tbody>
          </table></div>
        </section>

        <section className="admin-section pass-verification">
          <h2>QR seating pass verification</h2>
          <label>Pass token<input value={verificationToken} onChange={(event) => setVerificationToken(event.target.value)} placeholder="Paste scanned pass token" /></label>
          <button onClick={verifyPass}>Verify pass</button>
        </section>
      </>}
      <footer className="site-footer">
        <span>50 tables · 400 seats · 8 seats per table · Bride side (T01–T25) &amp; Groom side (T26–T50)</span>
        <span>Booking codes (<code>WED-…</code>) are generated automatically by Supabase on confirmation.</span>
      </footer>
    </main>
  );
}

const CSS = `
@import url("https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=DM+Sans:wght@400;500;600;700&display=swap");
:root{font-family:"DM Sans",Arial,sans-serif;color:#29352f;background:#f7f6f1;font-synthesis:none;text-rendering:optimizeLegibility;--ink:#29352f;--muted:#758078;--green:#4c765e;--green-dark:#355944;--gold:#c8a875;--line:#e4e6df;--paper:#fff}
*{box-sizing:border-box}
body{margin:0;min-width:320px;background:radial-gradient(ellipse at 50% -20%,#fff 0,#f7f6f1 62%);color:var(--ink);font:15px "DM Sans",Arial,sans-serif}
main{max-width:1460px;margin:auto;padding:24px 20px 56px}
header{position:relative;overflow:hidden;padding:32px 20px 24px;text-align:center;background:#f1f2eb;border:1px solid #e6e8df;border-radius:22px}
header:before,header:after{position:absolute;top:50%;width:21%;height:1px;background:linear-gradient(90deg,transparent,#d4c7a6);content:""}
header:before{left:4%}header:after{right:4%;transform:scaleX(-1)}
header h1{margin:3px 0 0;font:600 clamp(2rem,4vw,3rem)/1.1 "Cormorant Garamond",Georgia,serif;letter-spacing:.01em;color:#33483b}
.header-mark{display:block;color:#b9975d;font-size:19px}
.header-subtitle{margin:7px 0 18px;color:var(--muted);font-size:13px;letter-spacing:.05em}
nav{display:flex;justify-content:center;gap:8px}
input,select,button{font:inherit}
button{cursor:pointer}
nav button,.confirm-button{min-height:42px;padding:10px 24px;border:1px solid var(--green);border-radius:999px;background:transparent;color:var(--green-dark);font-weight:600;transition:background .18s,color .18s,transform .18s}
nav button:hover,.confirm-button:hover:not(:disabled){background:var(--green-dark);color:#fff;transform:translateY(-1px)}
nav button.nav-active{background:var(--green-dark);color:#fff}
button:disabled{cursor:not-allowed;opacity:.65}
.booking-panel{margin:22px 0 16px;padding:24px 26px;background:var(--paper);border:1px solid var(--line);border-radius:18px;box-shadow:0 10px 28px #26382c0a}
.booking-heading{text-align:center}
.eyebrow{margin:0 0 4px;color:#a78a58;font-size:10px;font-weight:700;letter-spacing:.2em;text-transform:uppercase}
.booking-heading h2{margin:0;font:600 2rem "Cormorant Garamond",Georgia,serif;color:#344a3c}
.booking-heading>p:last-child{margin:4px 0 20px;color:var(--muted);font-size:13px}
.booking-fields{display:grid;grid-template-columns:1.15fr 1.15fr 1.2fr .8fr .65fr;gap:12px;align-items:end}
.booking-fields label{display:grid;gap:6px;color:#58665d;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.booking-fields input,.booking-fields select,.card input,.row input{width:100%;min-width:0;height:43px;padding:0 12px;border:1px solid #dfe3dc;border-radius:9px;outline:none;background:#fcfcfa;color:var(--ink);font-size:14px;text-transform:none;letter-spacing:normal}
.booking-fields input:focus,.booking-fields select:focus,.card input:focus,.row input:focus{border-color:#789682;box-shadow:0 0 0 3px #78968220}
.seating-card{overflow:hidden;background:var(--paper);border:1px solid var(--line);border-radius:18px;box-shadow:0 10px 28px #26382c0a}
.seat-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:9px 22px;padding:16px;border-bottom:1px solid var(--line);color:#59665e;font-size:12px}
.seat-legend span{display:inline-flex;align-items:center;gap:7px}
.legend-dot{width:11px;height:11px;border-radius:3px}
.legend-dot.free{background:#fff;border:1.5px solid #68a67a}
.legend-dot.taken{background:#e5e8e4;border:1px solid #d7dcd6}
.legend-dot.mine{background:#62866d;border:1px solid #62866d}
.legend-dot.off{background:#f1f2ef;border:1px solid #e4e6e2}
.seating-scroll{overflow-x:auto;padding:20px 12px 10px}
.seating-map{min-width:960px;max-width:1360px;margin:auto}
.section-head,.seat-row{display:grid;grid-template-columns:26px minmax(0,1fr) 24px minmax(0,1fr);align-items:center;column-gap:8px}
.section-head{margin:0 0 9px}
.section-name{text-align:center;color:#516558;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.bride-name{grid-column:2}.groom-name{grid-column:4}
.stage{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:88px;margin:0 5.2% 18px;border:1px solid #d7e5d9;border-radius:44% 44% 9px 9px / 70% 70% 9px 9px;background:linear-gradient(180deg,#f3f7f0,#eaf1e9);box-shadow:inset 0 -7px 0 #e2ebdf;color:#43594a}
.stage-kicker{font-size:9px;letter-spacing:.24em;color:#9a865e}
.stage strong{margin-top:2px;font:600 1.8rem "Cormorant Garamond",Georgia,serif}
.stage-flourish{position:absolute;bottom:8px;color:#b89a65;font-size:12px}
.table-rows{display:grid;gap:8px}
.seat-row{position:relative;min-height:118px;padding:6px 0;border-bottom:1px solid #f0f1ed}
.seat-row:last-child{border-bottom:0}
.row-label{display:grid;width:25px;height:25px;place-items:center;border-radius:50%;background:#f2f3ee;color:#68776c;font:600 11px "DM Sans",Arial,sans-serif}
.side-seats{display:grid;min-width:0;width:100%;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;align-items:center}
.seat-table{position:relative;justify-self:center;width:100%;max-width:116px;aspect-ratio:1;min-width:0;border:1.5px solid #d6ded4;border-radius:50%;background:radial-gradient(circle,#fff 0 42%,#f7f9f5 43% 100%);transition:background .18s,border-color .18s,box-shadow .18s,opacity .18s}
.seat-table.is-wrong-side{border-style:dashed;border-color:#d4d8d1;background:radial-gradient(circle,#fbfbfa 0 42%,#f1f2ee 43% 100%);opacity:.78}
.seat-table.is-locked{border-color:#d8b88a;background:radial-gradient(circle,#fffaf0 0 42%,#f5edde 43% 100%)}
.seat-table.is-focused{border-color:#6e9478;background:radial-gradient(circle,#f2f7f1 0 42%,#e8f2e7 43% 100%);box-shadow:0 0 0 3px #78968224}
.table-label{position:absolute;z-index:1;top:50%;left:50%;display:flex;width:40px;height:40px;flex-direction:column;align-items:center;justify-content:center;transform:translate(-50%,-50%);padding:0;border:1px solid #d8dfd6;border-radius:50%;background:#fff;color:#354e3e;font:600 14px "Cormorant Garamond",Georgia,serif}
.table-label span{color:#78867b;font:500 6.5px "DM Sans",Arial,sans-serif;letter-spacing:.05em;text-transform:uppercase}
.table-label:hover{border-color:#789682;color:var(--green-dark);box-shadow:0 2px 6px #35594422}
.table-comfort-tag{position:absolute;z-index:3;right:-6px;top:2px;padding:1px 5px;border-radius:999px;background:#fff;color:#754;box-shadow:0 1px 4px #0002;font-size:7.5px}
.table-comfort-tag.warm{background:#fff0d8;color:#9a5420}
.table-comfort-tag.cold{background:#dceefa;color:#28627d}
.table-temperature{position:absolute;z-index:3;left:-6px;bottom:2px;padding:1px 4px;border:1px solid #dfe7dd;border-radius:999px;background:#fff;color:#405c48;box-shadow:0 1px 4px #0002;font-size:7.5px}
.table-temperature.cool{color:#28627d;background:#edf8ff}
.table-temperature.medium{color:#76521f;background:#fff8e8}
.seat-orbit{position:absolute;inset:0}
.seat{position:absolute;display:grid;width:20px;height:20px;place-items:center;transform:translate(-50%,-50%);padding:0;border:1.5px solid #599a6c;border-radius:6px;background:#fff;color:#356544;font-size:9px;font-weight:700;transition:box-shadow .14s,background .14s,transform .14s}
.seat.free:hover{z-index:2;transform:translate(-50%,-50%) scale(1.1);box-shadow:0 2px 7px #456d4c35}
.seat.taken{border-color:#c98d82;background:#f0d8d3;color:#823c31}
.seat.mine{border-color:#3d6b4c;background:#3d6b4c;color:#fff;box-shadow:0 0 0 2px #3d6b4c2e}
.seat.off{border-color:#cfd4cc;background:#eaede8;color:#7a837b}
.center-aisle{align-self:stretch;border-right:1px dashed #d3dbd1;border-left:1px dashed #d3dbd1}
.stage-front{width:34%;height:13px;margin:17px auto 0;border:1px solid #d9e6d9;border-bottom:3px solid #d1dfd1;border-radius:50% 50% 5px 5px;background:#edf3eb}
.seat-summary{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;padding:15px 20px;border-top:1px solid var(--line);background:#fcfcfa}
.seat-summary p{margin:0;color:#5d6960;font-size:13px}
.seat-summary strong{color:#355944}
.confirm-button{min-width:170px;background:var(--green-dark);color:white}
.confirm-button:hover:not(:disabled){background:#294936}
.side-switcher{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:14px 16px 0;max-width:520px;margin:auto}
.side-switcher button{display:flex;flex-direction:column;align-items:center;gap:2px;padding:10px 14px;border:1.5px solid #d9dfd7;border-radius:12px;background:#fafbf8;color:#4a5a50;font-weight:700;font-size:13px;transition:all .16s}
.side-switcher button span{font-size:11px;font-weight:500;color:#77847a}
.side-switcher button.active{border-color:var(--green-dark);background:var(--green-dark);color:#fff}
.side-switcher button.active span{color:#d9e8dd}
.inline-error{margin:0 16px 12px;padding:10px 14px;border:1px solid #e4b5a6;border-radius:10px;background:#fff1ec;color:#8c3b28;font-size:13px;font-weight:500;text-align:center}
.confirmation-card{max-width:740px;padding:30px 28px}
.confirmation-badge{display:grid;width:54px;height:54px;margin:0 auto 10px;place-items:center;border-radius:50%;background:#e4f2e8;border:2px solid #4c8c61;color:#2e6b43;font-size:26px;font-weight:700}
.confirmation-subtitle{margin:6px auto 18px;max-width:520px;color:var(--muted);font-size:13px}
.verification-summary{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:16px 0;padding:16px;border:1px solid #d6e2d5;border-radius:14px;background:#f7faf5}
.verification-summary>div{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:8px}
.verification-summary span{color:#617065;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.verification-summary .code{margin:0;color:#2e4a38;font:700 1.75rem/1.15 "Cormorant Garamond",Georgia,serif;letter-spacing:1.5px}
.verification-summary .verified-phone{margin:0;color:#2e4a38;font:600 1.15rem/1.3 "DM Sans",Arial,sans-serif}
.verification-summary small{color:var(--muted);font-size:11px}
.confirmation-details{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin:16px 0;text-align:left}
.confirmation-details>div{padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#fcfcfa}
.confirmation-details span{display:block;color:var(--muted);font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.confirmation-details strong{display:block;margin-top:3px;color:var(--ink);font-size:13px;word-break:break-word}
.confirmation-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:16px}
.lookup-box{margin:14px 0;padding:16px;border:1px solid #dfe5dc;border-radius:14px;background:#f9faf7}
.lookup-mode{display:inline-flex;gap:6px;padding:4px;border:1px solid #dce2d9;border-radius:999px;background:#fff;margin-bottom:8px}
.lookup-mode button{margin:0!important;padding:7px 14px!important;border:0!important;border-radius:999px;background:transparent!important;color:#55665b!important;font-size:12px;font-weight:600}
.lookup-mode button.active{background:var(--green-dark)!important;color:#fff!important}
.phone-input-group{display:grid;grid-template-columns:minmax(115px,145px) minmax(0,1fr);gap:6px}
.phone-input-group select{min-width:0;font-size:12px;padding:0 6px}
.guest-members-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin:10px 0 18px}
.guest-member-row{display:grid;grid-template-columns:1fr 86px;gap:8px;align-items:end;padding:10px;border:1px solid var(--line);border-radius:10px;background:#fafbf8}
.guest-member-row label{display:grid;gap:5px;color:#58665d;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.guest-member-row input{min-height:38px;padding:6px 10px;border:1px solid #dfe3dc;border-radius:8px;background:#fff;font-size:13px}
.uncle-badge{grid-column:1/-1;justify-self:start;padding:3px 9px;border-radius:999px;background:#fff3da;border:1px solid #e6c687;color:#7a5216;font-size:11px;font-weight:600}
.one-time-warning{margin:8px auto 14px;max-width:560px;padding:10px 14px;border:1px solid #e3c27d;border-radius:10px;background:#fff9e8;color:#755219;font-size:13px}
.glb-gated-panel{padding:14px 16px;border-bottom:1px solid var(--line);background:#fafbf8;text-align:center}
.confirmed-3d-panel{margin:18px 0;border:1px solid var(--line);border-radius:14px}
.password-input-group{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;align-items:center}
.password-input-group button{margin:0!important;padding:9px 14px!important}
.auth-card,.auth-form{max-width:480px;display:grid;gap:10px}
.auth-sql{margin:4px 0;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:#f8f9f6;font-size:11px;overflow:auto;text-align:left}
.site-footer{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 20px;margin-top:28px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:12px;text-align:center}
.card{text-align:center;background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:24px;margin:20px auto;max-width:560px;box-shadow:0 10px 28px #26382c0a}
.card h2{font:600 2rem "Cormorant Garamond",Georgia,serif;color:#344a3c}
.card button{margin:4px;padding:10px 18px;border:1px solid var(--green);border-radius:999px;background:var(--green-dark);color:white}
.code{font:600 2rem "Cormorant Garamond",Georgia,serif;letter-spacing:2px}
.msg{margin:12px 0;padding:12px 16px;border:1px solid #e8c6b8;border-radius:10px;background:#fff1eb;color:#8f4935;text-align:center}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin:18px 0}
.stats div{padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--paper);color:#657269;font-size:12px}
.stats strong{display:block;color:#405c48;font:600 2rem "Cormorant Garamond",Georgia,serif}
.stats button{padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--paper);color:var(--ink)}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;margin:14px 0}
.row button{padding:10px 16px;border:1px solid var(--green);border-radius:999px;background:var(--green-dark);color:#fff}
.hall{overflow:auto;border:1px solid var(--line);border-radius:12px;background:var(--paper)}
table{width:100%;border-collapse:collapse}td,th{padding:10px;border-bottom:1px solid var(--line);text-align:left}th{color:#6b786e;font-size:11px;text-transform:uppercase;letter-spacing:.07em}
.setup-card{max-width:680px}.setup-card pre{margin:16px auto;padding:14px;background:#f8f9f6;text-align:left;overflow:auto;border-radius:8px;border:1px solid var(--line)}
.setup-notice{margin:14px 0;padding:12px 16px;border:1px solid #e6d6ad;border-radius:10px;background:#fff9e9;color:#735d2c;text-align:center}
.guest-editor{margin-top:22px;text-align:left}
.guest-editor h3,.admin-section h3{margin:18px 0 10px;color:#405c48;font:600 1.35rem "Cormorant Garamond",Georgia,serif}
.preference-grid label,.exchange-fields label,.zone-admin-card label,.pass-verification label{display:grid;gap:6px;color:#58665d;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.preference-grid input:not([type=checkbox]),.preference-grid select,.preference-grid textarea,.exchange-fields input,.exchange-fields select,.zone-admin-card input,.constraint-editor input,.constraint-editor select,.mapping-table input,.mapping-table select,.pass-verification input{width:100%;min-width:100px;min-height:40px;padding:8px 10px;border:1px solid #dfe3dc;border-radius:8px;background:#fcfcfa;color:var(--ink);font:13px "DM Sans",Arial,sans-serif}
.preference-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;align-items:start;margin-top:12px}
.preference-grid .check-label,.check-label{display:flex;align-items:center;gap:9px;min-height:42px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:#fafbf8;font-size:12px;text-transform:none;letter-spacing:normal}
.check-label input{width:17px;height:17px;accent-color:var(--green)}
.requirements-label{grid-column:1/-1}
.preference-grid textarea{min-height:72px;resize:vertical}
.consent-label{margin-top:12px}
.focused-table-info{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px 18px;padding:12px 16px;border-bottom:1px solid var(--line);background:#fcfcfa;color:#5e6b62;font-size:12px}
.focused-table-info strong{color:#405c48;font-size:14px}
.temperature-warning{color:#a44925!important}
.seat-table.heat-stage{background:radial-gradient(circle,#fff 0 42%,#c9e6d0 43% 100%)}
.seat-table.heat-middle{background:radial-gradient(circle,#fff 0 42%,#f2d89c 43% 100%)}
.seat-table.heat-last{background:radial-gradient(circle,#fff 0 42%,#c3dced 43% 100%)}
.accessible-seat{border-color:#217c42!important;box-shadow:0 0 0 2px #217c4233}
.legend-dot.accessible-legend{background:#e5f4e8;border:1px solid #217c42}
.heatmap-toggle,.secondary-button{padding:7px 12px;border:1px solid #9bb39e;border-radius:999px;background:#fff;color:#355944;font-size:11px;font-weight:600}
.seat-summary{flex-wrap:wrap}
.exchange-panel{max-width:none;text-align:left}
.exchange-panel>p{color:var(--muted);font-size:13px}
.exchange-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:16px 0}
.exchange-request{margin:12px 0;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fcfcfa}
.exchange-request p{margin:5px 0}
.exchange-current-booking{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 18px;margin:12px 0;padding:13px;border:1px solid #dfe7dd;border-radius:12px;background:#f8faf6;color:#58665d;font-size:12px}
.exchange-current-booking strong{color:#355944}
.exchange-map-shell{overflow-x:auto;margin:16px 0;padding:14px;border:1px solid var(--line);border-radius:14px;background:#fbfcf9}
.exchange-map-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 18px;margin-bottom:12px;color:#68756b;font-size:11px}
.exchange-map-legend span{display:inline-flex;align-items:center;gap:6px}
.exchange-map-legend i{width:11px;height:11px;border:1px solid #fff;border-radius:50%;box-shadow:0 0 0 1px #cbd4ca}
.exchange-map-legend i.available{background:#e8f3e8}
.exchange-map-legend i.occupied{background:#f2ded9}
.exchange-map-legend i.current{background:#ead9af}
.exchange-map{display:grid;min-width:740px;gap:7px}
.exchange-map-row{display:grid;grid-template-columns:26px minmax(0,1fr) 24px minmax(0,1fr);align-items:center;gap:7px;padding:4px 0}
.exchange-map-head{padding-bottom:0}
.exchange-map-side{display:grid;grid-template-columns:repeat(5,minmax(52px,1fr));gap:6px}
.exchange-map-aisle{height:100%;border-right:1px dashed #dfe4dc;border-left:1px dashed #dfe4dc}
.exchange-panel .exchange-map-table{display:flex;aspect-ratio:1;min-width:0;max-width:118px;flex-direction:column;align-items:center;justify-content:center;justify-self:center;gap:2px;padding:5px;border:1px solid #d4dfd4;border-radius:50%;background:#e8f3e8;color:#355944;box-shadow:inset 0 0 0 5px #ffffff90;transition:transform .15s,box-shadow .15s}
.exchange-panel .exchange-map-table:hover{transform:translateY(-2px);box-shadow:0 3px 12px #33483b20}
.exchange-map-table strong{font:600 16px "Cormorant Garamond",Georgia,serif}
.exchange-map-table small{font-size:8px;line-height:1.2}
.exchange-panel .exchange-map-table.occupied{border-color:#e4b7aa;background:#f2ded9;color:#764b40}
.exchange-panel .exchange-map-table.current{border-color:#c8a875;background:#ead9af;color:#594b2e}
.exchange-map-table.selected{outline:3px solid #547e61;outline-offset:2px}
.exchange-table-info{margin:12px 0;padding:16px;border:1px solid #dfe7dd;border-radius:12px;background:#f8faf6;text-align:center}
.exchange-table-info h3{margin:0 0 8px;color:#405c48;font:600 1.4rem "Cormorant Garamond",Georgia,serif}
.exchange-table-info p{margin:5px 0;color:#58665d;font-size:12px}
.exchange-table-info button{margin-top:8px}
.pass-grid{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;margin:18px auto}
.pass-card{display:flex;min-width:150px;flex-direction:column;align-items:center;gap:7px;padding:12px;border:1px solid var(--line);border-radius:12px;background:#fff}
.pass-card strong{color:#405c48}
.pass-card span{font-size:12px;color:var(--muted)}
.verification-card{border-width:2px}
.verification-card.valid-pass{border-color:#60a374}
.verification-card.invalid-pass{border-color:#c46c54}
.admin-section{margin:22px 0;padding:22px;border:1px solid var(--line);border-radius:16px;background:var(--paper);box-shadow:0 10px 28px #26382c0a}
.admin-section>p{color:var(--muted);font-size:13px}
.admin-section>button,.proposal-card button,.proposal-list button,.constraint-editor button,.constraint-list button,.pass-verification button{padding:9px 14px;border:1px solid var(--green);border-radius:999px;background:var(--green-dark);color:#fff;font-weight:600}
.admin-section details{margin-top:16px}
.admin-section summary{padding:11px;border:1px solid var(--line);border-radius:9px;background:#fafbf8;color:#405c48;font-weight:600;cursor:pointer}
.glb-viewer-wrap{margin:14px 0}
.seat-pov-panel{margin:18px 0;padding:16px;border:1px solid var(--line);border-radius:14px;background:#fbfcf9}
.seat-pov-heading{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px}
.seat-pov-heading h3{margin:0;color:#405c48;font:600 1.4rem "Cormorant Garamond",Georgia,serif}
.seat-pov-frame{display:block;width:100%;height:min(68vh,620px);min-height:320px;border:1px solid var(--line);border-radius:10px;background:#f7f6f1}
.glb-viewer{height:min(58vh,540px);min-height:300px;overflow:hidden;border:1px solid var(--line);border-radius:14px;background:#f7f6f1}
.glb-viewer canvas{display:block;width:100%;height:100%}
.glb-viewer-message,.glb-status{padding:16px;border:1px dashed #cbd6ca;border-radius:10px;background:#fafbf8;color:#637168;text-align:center}
.glb-status.error{color:#9e4935}
.glb-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:12px 22px;margin-top:10px;color:#647167;font-size:11px}
.glb-legend span{display:inline-flex;align-items:center;gap:6px}
.glb-legend i{width:11px;height:11px;border-radius:50%}
.glb-legend .access-marker{border:2px solid #247a43;background:#fff}
.mapping-table{min-width:1500px}
.mapping-table input,.mapping-table select{min-width:105px}
.small-note{color:#7d6a3d!important;font-size:12px!important}
.zone-admin-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.zone-admin-card{display:grid;gap:10px;padding:15px;border:1px solid var(--line);border-radius:12px;background:#fafbf8}
.zone-admin-card strong{color:#405c48}
.zone-admin-card span{font-size:11px;color:var(--muted)}
.constraint-editor{display:flex;flex-wrap:wrap;gap:8px}
.constraint-editor input,.constraint-editor select{flex:1}
.constraint-list,.proposal-list{display:grid;gap:8px;margin-top:14px}
.constraint-list>div,.proposal-list>article,.proposal-card{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fcfcfa}
.constraint-list button{padding:6px 10px}
.optimizer-fields{grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}
.optimizer-fields label{min-width:0}
.proposal-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-top:16px}
.proposal-card{align-items:flex-start;flex-direction:column}
.proposal-card span{font-size:12px;color:var(--muted)}
.pass-verification{display:flex;flex-wrap:wrap;align-items:end;gap:12px}
.pass-verification label{flex:1;min-width:240px}
.admin-section .hall{margin:10px 0}
.admin-section .row{justify-content:flex-start}
.admin-section .stats{margin-top:10px}
.venue-weather{max-width:760px;text-align:left}
.venue-weather h2{text-align:center}
.venue-coordinate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:18px 0}
.venue-coordinate-grid label{display:grid;gap:6px;color:#58665d;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.venue-actions{display:flex;justify-content:center;gap:8px;margin-bottom:16px}
.venue-actions button{margin:0}
.venue-condition-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:16px}
.venue-condition-grid article{display:flex;min-height:130px;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:14px;border:1px solid var(--line);border-radius:12px;background:#fafbf8;text-align:center}
.venue-condition-grid strong{color:#405c48}
.venue-condition-grid span{font:600 1.7rem "Cormorant Garamond",Georgia,serif}
.venue-condition-grid small{color:var(--muted)}
.venue-elevation{text-align:center}
.venue-operations{max-width:760px;text-align:left}
.venue-operations.venue-admin{max-width:none}
.venue-address{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:end}
.venue-address label,.window-mark-controls label{display:grid;gap:6px;color:#58665d;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.venue-address button,.venue-operations button{padding:9px 14px;border:1px solid var(--green);border-radius:999px;background:var(--green-dark);color:#fff}
.venue-status{padding:10px;border-radius:8px;background:#f4f7f2;color:#405c48}
.venue-weather-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:14px 0}
.venue-weather-summary>div{display:flex;min-height:88px;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:8px;border:1px solid var(--line);border-radius:10px;background:#fafbf8;text-align:center}
.venue-weather-summary b{font:600 1.35rem "Cormorant Garamond",Georgia,serif}
.venue-weather-summary span{color:var(--muted);font-size:11px}
.window-mark-controls{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0}
.window-mark-controls select,.window-mark-controls input{min-height:40px}
.hall-photo-marking{position:relative;margin:12px 0;border:1px solid var(--line);overflow:hidden}
.hall-photo-marking img{display:block;width:100%;max-height:520px;object-fit:contain;cursor:crosshair}
.window-marker{position:absolute;width:24px;height:24px;transform:translate(-50%,-50%);border:2px solid #fff;border-radius:50%;background:#d39a2f;color:#fff;font-size:9px;font-weight:800;text-align:center;line-height:21px;pointer-events:none}
.mark-list{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.mark-list>span{padding:7px;border:1px solid var(--line);border-radius:8px;background:#fafbf8;font-size:12px}
.mark-list button{margin-left:6px;padding:3px 7px!important}
.venue-table-status{margin-top:14px;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fafbf8}
.comfort-choice{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.comfort-choice button.selected{outline:3px solid #c8a875}
.table-weather-report{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px 12px;margin:12px 0;padding:12px;border:1px solid #dfe7dd;border-radius:10px;background:#f8faf6}
.table-weather-report strong,.table-weather-report span{grid-column:1}
.table-weather-report b{grid-column:2;grid-row:1/3;font:600 1.8rem "Cormorant Garamond",Georgia,serif;color:#405c48}
.table-weather-report span{color:#657269;font-size:12px}
@media(max-width:520px){.venue-coordinate-grid,.venue-condition-grid{grid-template-columns:1fr}.venue-actions{flex-direction:column}.venue-actions button{width:100%}}
@media(max-width:850px){main{padding:16px}.booking-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.booking-fields label:first-child{grid-column:span 1}.booking-fields label:nth-child(3){grid-column:span 2}.booking-fields label:nth-child(4),.booking-fields label:nth-child(5){grid-column:span 1}header:before,header:after{width:10%}}
@media(max-width:520px){main{padding:10px}.header-subtitle{max-width:230px;margin:7px auto 16px}header{padding:25px 12px 19px;border-radius:16px}.booking-panel{padding:20px 14px}.booking-fields{gap:9px}.booking-fields label{font-size:10px}.seat-legend{gap:10px 14px;font-size:11px}.seating-scroll{padding:18px 10px 8px}.seat-summary{justify-content:center;text-align:center}.confirm-button{width:100%}.verification-summary,.side-switcher{grid-template-columns:1fr}}
@media print{header,.msg,.booking-fields,.seat-legend,.confirm-button{display:none}.seating-card,.booking-panel{box-shadow:none}}
`;

createRoot(document.getElementById("root")).render(isConfigured || awsEnabled() ? <App /> : <SetupRequired />);
