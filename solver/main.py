import os
import re
import hashlib
import hmac
import json
from typing import Literal
from uuid import UUID

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from ortools.sat.python import cp_model
from pydantic import BaseModel, Field

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_ANON_KEY = os.environ.get("SUPABASE_ANON_KEY", "")
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173").split(",")
    if origin.strip()
]
SUPABASE_SERVICE_ROLE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
WHATSAPP_ACCESS_TOKEN = os.environ.get("WHATSAPP_ACCESS_TOKEN", "")
WHATSAPP_PHONE_NUMBER_ID = os.environ.get("WHATSAPP_PHONE_NUMBER_ID", "")
WHATSAPP_APP_SECRET = os.environ.get("WHATSAPP_APP_SECRET", "")
WHATSAPP_VERIFY_TOKEN = os.environ.get("WHATSAPP_VERIFY_TOKEN", "")
WHATSAPP_GRAPH_VERSION = os.environ.get("WHATSAPP_GRAPH_VERSION", "v23.0")
WHATSAPP_LANGUAGE = os.environ.get("WHATSAPP_TEMPLATE_LANGUAGE", "en")
WHATSAPP_TEMPLATES = {
    "exchange_request": os.environ.get("WHATSAPP_TEMPLATE_EXCHANGE_REQUEST", ""),
    "exchange_declined": os.environ.get("WHATSAPP_TEMPLATE_EXCHANGE_DECLINED", ""),
    "exchange_confirmed": os.environ.get("WHATSAPP_TEMPLATE_EXCHANGE_CONFIRMED", ""),
}
FRONTEND_PUBLIC_URL = os.environ.get("FRONTEND_PUBLIC_URL", "").rstrip("/")

app = FastAPI(title="Wedding seating optimizer", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


class TableOption(BaseModel):
    id: int = Field(ge=1, le=50)
    side: Literal["Bride", "Groom"]
    zone_id: Literal["stage", "middle", "last"]
    temperature_c: float
    available_seats: int = Field(ge=0, le=8)
    available_seat_numbers: list[int] = Field(default_factory=list)
    locked: bool = False
    locked_for: str | None = None
    accessible_seat_numbers: list[int] = Field(default_factory=list)
    step_free_route: bool = False
    circulation_clearance_cm: int = Field(default=0, ge=0)
    sheltered: bool = False
    draft_exposed: bool = False
    distance_from_entry: int = Field(default=0, ge=0)
    occupied_families: list[str] = Field(default_factory=list)
    occupied_guest_names: list[str] = Field(default_factory=list)
    occupied_uncle_families: list[str] = Field(default_factory=list)


class SeparatePair(BaseModel):
    family_a: str
    family_b: str


class Preferences(BaseModel):
    grandparents_seating: bool = False
    wheelchair_required: bool = False
    temperature_preference: Literal["none", "cooler", "neutral", "warmer"] = "none"
    family_grouping: Literal["together", "flexible"] = "together"
    avoid_draughts: bool = True


class NewBooking(BaseModel):
    family: str = Field(min_length=1, max_length=120)
    rep: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=7, max_length=25)
    side: Literal["Bride", "Groom"]
    guest_names: list[str] = Field(min_length=1, max_length=8)
    guest_ages: list[int] = Field(default_factory=list)
    preferences: Preferences = Field(default_factory=Preferences)


class SolveRequest(BaseModel):
    booking: NewBooking
    tables: list[TableOption] = Field(min_length=1, max_length=50)
    separate_families: list[SeparatePair] = Field(default_factory=list)
    separate_guests: list[SeparatePair] = Field(default_factory=list)
    alternatives: int = Field(default=3, ge=1, le=5)


class ExchangeDispatchRequest(BaseModel):
    request_reference: str = Field(min_length=8, max_length=20, pattern=r"^EX-[A-F0-9]+$")
    booking_code: str = Field(min_length=4, max_length=40)
    phone: str = Field(min_length=7, max_length=30)


class NotificationRetryRequest(BaseModel):
    notification_id: UUID


def _normalize(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip()).casefold()


async def require_admin(authorization: str | None = Header(default=None)) -> str:
    if not SUPABASE_URL or not SUPABASE_ANON_KEY:
        raise HTTPException(status_code=503, detail="Configure SUPABASE_URL and SUPABASE_ANON_KEY for the solver service")
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Sign in as an administrator")
    token = authorization.split(" ", 1)[1].strip()
    headers = {
        "apikey": SUPABASE_ANON_KEY,
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    async with httpx.AsyncClient(timeout=10) as client:
        user_response = await client.get(f"{SUPABASE_URL}/auth/v1/user", headers=headers)
        if user_response.status_code != 200:
            raise HTTPException(status_code=401, detail="The Supabase session is invalid or expired")
        admin_response = await client.post(f"{SUPABASE_URL}/rest/v1/rpc/is_admin", headers=headers, json={})
    if admin_response.status_code != 200 or admin_response.json() is not True:
        raise HTTPException(status_code=403, detail="Admin access is required")
    return token


def _table_cost(table: TableOption, booking: NewBooking) -> int:
    prefs = booking.preferences
    cost = table.distance_from_entry * 2
    if prefs.temperature_preference == "cooler":
        cost += int(table.temperature_c * 100)
    elif prefs.temperature_preference == "warmer":
        cost += int((40 - table.temperature_c) * 100)
    elif prefs.temperature_preference == "neutral":
        cost += int(abs(table.temperature_c - 26) * 100)

    if prefs.grandparents_seating and not table.sheltered:
        cost += 5000
    if prefs.avoid_draughts and table.draft_exposed:
        cost += 1200
    if prefs.family_grouping == "together":
        if any(_normalize(name) == _normalize(booking.family) for name in table.occupied_families):
            cost -= 1000
    return cost


def _is_separated(table: TableOption, family_name: str, pairs: list[SeparatePair]) -> bool:
    occupied = {_normalize(name) for name in table.occupied_families}
    family = _normalize(family_name)
    return any(
        (family == _normalize(pair.family_a) and _normalize(pair.family_b) in occupied)
        or (family == _normalize(pair.family_b) and _normalize(pair.family_a) in occupied)
        for pair in pairs
    )


def _guests_are_separated(table: TableOption, guest_names: list[str], pairs: list[SeparatePair]) -> bool:
    proposed = {_normalize(name) for name in guest_names}
    occupied = {_normalize(name) for name in table.occupied_guest_names}
    return any(
        (_normalize(pair.family_a) in proposed and _normalize(pair.family_b) in proposed)
        or (_normalize(pair.family_a) in proposed and _normalize(pair.family_b) in occupied)
        or (_normalize(pair.family_b) in proposed and _normalize(pair.family_a) in occupied)
        for pair in pairs
    )


def _solve_options(request: SolveRequest) -> list[dict]:
    booking = request.booking
    guest_count = len(booking.guest_names)
    if any(not name.strip() for name in booking.guest_names):
        raise HTTPException(status_code=422, detail="Every guest needs a name")
    if not re.fullmatch(r"[+0-9 ()-]{7,25}", booking.phone):
        raise HTTPException(status_code=422, detail="Enter a valid contact number")
    has_uncle = any(age > 40 for age in booking.guest_ages)
    for table in request.tables:
        if (
            len(set(table.available_seat_numbers)) != len(table.available_seat_numbers)
            or any(seat < 1 or seat > 8 for seat in table.available_seat_numbers)
            or table.available_seats != len(table.available_seat_numbers)
            or len(set(table.accessible_seat_numbers)) != len(table.accessible_seat_numbers)
            or any(seat < 1 or seat > 8 for seat in table.accessible_seat_numbers)
        ):
            raise HTTPException(status_code=422, detail=f"Table {table.id} has an invalid seat map")

    candidates = []
    for table in request.tables:
        if (
            table.side != booking.side
            or table.available_seats < guest_count
            or len(set(table.available_seat_numbers)) < guest_count
            or (table.locked and _normalize(table.locked_for or "") != _normalize(booking.family))
        ):
            continue
        if booking.preferences.wheelchair_required and not (
            table.step_free_route
            and table.circulation_clearance_cm >= 90
            and set(table.accessible_seat_numbers).intersection(table.available_seat_numbers)
        ):
            continue
        if booking.preferences.grandparents_seating and table.draft_exposed:
            continue
        if has_uncle and any(_normalize(f) != _normalize(booking.family) for f in table.occupied_families):
            continue
        if any(_normalize(f) != _normalize(booking.family) for f in table.occupied_uncle_families):
            continue
        if _is_separated(table, booking.family, request.separate_families):
            continue
        if _guests_are_separated(table, booking.guest_names, request.separate_guests):
            continue
        candidates.append(table)

    if not candidates:
        raise HTTPException(status_code=422, detail="No table satisfies capacity, wedding side, accessibility, and family constraints")

    model = cp_model.CpModel()
    assignments = {table.id: model.NewBoolVar(f"table_{table.id}") for table in candidates}
    model.AddExactlyOne(assignments.values())
    for table in candidates:
        model.Add(guest_count * assignments[table.id] <= table.available_seats)
    model.Minimize(sum(_table_cost(table, booking) * assignments[table.id] for table in candidates))

    options = []
    for _ in range(min(request.alternatives, len(candidates))):
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = 2.0
        solver.parameters.num_search_workers = 1
        status = solver.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            break
        chosen = next(table for table in candidates if solver.Value(assignments[table.id]))
        available_seat_numbers = sorted(chosen.available_seat_numbers)
        if booking.preferences.wheelchair_required:
            accessible = sorted(set(chosen.accessible_seat_numbers).intersection(available_seat_numbers))
            if not accessible:
                continue
            seat_numbers = sorted([
                accessible[0],
                *[seat for seat in available_seat_numbers if seat != accessible[0]][: guest_count - 1],
            ])
        else:
            seat_numbers = available_seat_numbers[:guest_count]
        options.append({
            "table_id": chosen.id,
            "score": _table_cost(chosen, booking),
            "temperature_c": chosen.temperature_c,
            "zone_id": chosen.zone_id,
            "seats": [chosen.id * 100 + seat for seat in seat_numbers],
        })
        model.Add(assignments[chosen.id] == 0)

    if not options:
        raise HTTPException(status_code=422, detail="The optimizer could not find a valid seating assignment")
    return options


@app.get("/health")
async def health():
    return {"ok": True, "solver": "ortools-cp-sat"}


@app.post("/solve")
async def solve(request: SolveRequest, _: str = Depends(require_admin)):
    options = _solve_options(request)
    return {
        "assignments": options,
        "new_booking": request.booking.model_dump(),
        "generated_at": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
    }


def _require_whatsapp_config(webhook: bool = False):
    required = {
        "SUPABASE_URL": SUPABASE_URL,
        "SUPABASE_SERVICE_ROLE_KEY": SUPABASE_SERVICE_ROLE_KEY,
        "WHATSAPP_ACCESS_TOKEN": WHATSAPP_ACCESS_TOKEN,
        "WHATSAPP_PHONE_NUMBER_ID": WHATSAPP_PHONE_NUMBER_ID,
        "FRONTEND_PUBLIC_URL": FRONTEND_PUBLIC_URL,
        "WHATSAPP_TEMPLATE_EXCHANGE_REQUEST": WHATSAPP_TEMPLATES["exchange_request"],
        "WHATSAPP_TEMPLATE_EXCHANGE_DECLINED": WHATSAPP_TEMPLATES["exchange_declined"],
        "WHATSAPP_TEMPLATE_EXCHANGE_CONFIRMED": WHATSAPP_TEMPLATES["exchange_confirmed"],
    }
    if webhook:
        required.update({
            "WHATSAPP_APP_SECRET": WHATSAPP_APP_SECRET,
            "WHATSAPP_VERIFY_TOKEN": WHATSAPP_VERIFY_TOKEN,
        })
    missing = [name for name, value in required.items() if not value]
    if missing:
        raise HTTPException(
            status_code=503,
            detail=f"WhatsApp integration is not configured on the server: {', '.join(missing)}",
        )
    if not re.fullmatch(r"v\d+\.\d+", WHATSAPP_GRAPH_VERSION):
        raise HTTPException(status_code=503, detail="WHATSAPP_GRAPH_VERSION must use a version such as v23.0")


def _service_headers() -> dict[str, str]:
    if not SUPABASE_SERVICE_ROLE_KEY or not SUPABASE_URL:
        raise HTTPException(status_code=503, detail="Configure Supabase service credentials on the backend")
    return {
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "Content-Type": "application/json",
    }


async def _service_rpc(function_name: str, payload: dict):
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.post(
            f"{SUPABASE_URL}/rest/v1/rpc/{function_name}",
            headers=_service_headers(),
            json=payload,
        )
    if response.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"Supabase notification operation failed ({response.status_code})")
    if not response.content:
        return None
    return response.json()


def _whatsapp_recipient(phone: str) -> str:
    if not phone.strip().startswith("+"):
        raise ValueError("The verified contact number must include its international country code for WhatsApp.")
    digits = re.sub(r"\D", "", phone)
    if not 8 <= len(digits) <= 15:
        raise ValueError("The verified contact number is not a valid international WhatsApp number.")
    return digits


def _template_message(notification: dict) -> dict:
    try:
        template_name = notification["template_name"]
        params = notification["template_params"]
        notification_id = notification["id"]
        request_reference = notification["request_reference"]
        phone = _whatsapp_recipient(notification["recipient_phone"])
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(f"Invalid notification record: {error}") from error
    configured_template = WHATSAPP_TEMPLATES.get(notification["notification_type"])
    if not configured_template or template_name != notification["notification_type"]:
        raise ValueError("The notification type has no matching approved WhatsApp template.")
    if not isinstance(params, list) or not params or any(not isinstance(value, str) for value in params):
        raise ValueError("The notification template parameters are invalid.")
    if not FRONTEND_PUBLIC_URL.startswith(("https://", "http://localhost")):
        raise ValueError("FRONTEND_PUBLIC_URL must use HTTPS outside local development.")
    portal_url = f"{FRONTEND_PUBLIC_URL}/?exchange={request_reference}"
    template_parameters = [{"type": "text", "text": value} for value in params]
    template_parameters.append({"type": "text", "text": portal_url})
    return {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": phone,
        "type": "template",
        "biz_opaque_callback_data": notification_id,
        "template": {
            "name": configured_template,
            "language": {"code": WHATSAPP_LANGUAGE},
            "components": [{"type": "body", "parameters": template_parameters}],
        },
    }


async def _finish_notification(notification_id: str, status: str, message_id: str | None = None, error: str | None = None):
    await _service_rpc("finish_whatsapp_notification", {
        "p_notification_id": notification_id,
        "p_status": status,
        "p_provider_message_id": message_id,
        "p_error_message": error,
    })


async def _send_notification(notification: dict) -> dict:
    notification_id = str(notification.get("id", ""))
    try:
        payload = _template_message(notification)
    except ValueError as error:
        await _finish_notification(notification_id, "failed", error=str(error))
        return {"notification_id": notification_id, "status": "failed", "error": str(error)}

    url = f"https://graph.facebook.com/{WHATSAPP_GRAPH_VERSION}/{WHATSAPP_PHONE_NUMBER_ID}/messages"
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            response = await client.post(
                url,
                headers={"Authorization": f"Bearer {WHATSAPP_ACCESS_TOKEN}", "Content-Type": "application/json"},
                json=payload,
            )
    except httpx.RequestError as error:
        message = f"WhatsApp Cloud API request failed: {error.__class__.__name__}"
        await _finish_notification(notification_id, "failed", error=message)
        return {"notification_id": notification_id, "status": "failed", "error": message}

    if response.status_code >= 400:
        try:
            provider_error = response.json().get("error", {}).get("message", "WhatsApp Cloud API rejected the message")
        except (ValueError, AttributeError):
            provider_error = "WhatsApp Cloud API rejected the message"
        message = f"WhatsApp Cloud API returned {response.status_code}: {str(provider_error)[:700]}"
        await _finish_notification(notification_id, "failed", error=message)
        return {"notification_id": notification_id, "status": "failed", "error": message}

    try:
        message_id = response.json()["messages"][0]["id"]
    except (ValueError, KeyError, IndexError, TypeError):
        message = "WhatsApp Cloud API returned success without a message ID; delivery cannot be confirmed."
        await _finish_notification(notification_id, "failed", error=message)
        return {"notification_id": notification_id, "status": "failed", "error": message}
    await _finish_notification(notification_id, "sent", message_id=message_id)
    return {"notification_id": notification_id, "status": "sent"}


@app.post("/whatsapp/exchanges/dispatch")
async def dispatch_exchange_notifications(request: ExchangeDispatchRequest):
    _require_whatsapp_config()
    notifications = await _service_rpc("claim_exchange_whatsapp_notifications", {
        "p_request_reference": request.request_reference,
        "p_booking_code": request.booking_code,
        "p_phone": request.phone,
    })
    results = []
    for notification in notifications or []:
        results.append(await _send_notification(notification))
    return {
        "request_reference": request.request_reference,
        "notifications": results,
        "message": "WhatsApp notification sent." if results and all(row["status"] == "sent" for row in results)
        else "No pending WhatsApp notification was claimed." if not results
        else "One or more WhatsApp notifications failed; check the admin notification queue.",
    }


@app.post("/whatsapp/admin/retry")
async def retry_whatsapp_notification(
    request: NotificationRetryRequest,
    token: str = Depends(require_admin),
):
    _require_whatsapp_config()
    notification = await _service_rpc("retry_whatsapp_notification", {
        "p_notification_id": str(request.notification_id),
    })
    if not notification:
        raise HTTPException(status_code=404, detail="Failed notification was not found")
    result = await _send_notification(notification)
    return result


@app.post("/whatsapp/admin/dispatch-pending")
async def dispatch_pending_whatsapp_notifications(_: str = Depends(require_admin)):
    _require_whatsapp_config()
    notifications = await _service_rpc("claim_pending_whatsapp_notifications", {})
    results = []
    for notification in notifications or []:
        results.append(await _send_notification(notification))
    return {
        "notifications": results,
        "message": "Pending notifications processed." if results else "There are no pending notifications.",
    }


@app.get("/whatsapp/webhook")
async def verify_whatsapp_webhook(request: Request):
    _require_whatsapp_config(webhook=True)
    query = request.query_params
    if query.get("hub.mode") == "subscribe" and hmac.compare_digest(query.get("hub.verify_token", ""), WHATSAPP_VERIFY_TOKEN):
        return int(query.get("hub.challenge", "0"))
    raise HTTPException(status_code=403, detail="WhatsApp webhook verification failed")


@app.post("/whatsapp/webhook")
async def receive_whatsapp_webhook(request: Request):
    _require_whatsapp_config(webhook=True)
    raw_body = await request.body()
    signature = request.headers.get("x-hub-signature-256", "")
    expected = "sha256=" + hmac.new(WHATSAPP_APP_SECRET.encode(), raw_body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise HTTPException(status_code=403, detail="Invalid WhatsApp webhook signature")
    try:
        payload = json.loads(raw_body)
    except json.JSONDecodeError as error:
        raise HTTPException(status_code=400, detail="Invalid WhatsApp webhook payload") from error
    updates = []
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            for status in change.get("value", {}).get("statuses", []):
                provider_status = status.get("status")
                if provider_status not in {"sent", "delivered", "read", "failed"}:
                    continue
                errors = status.get("errors", [])
                description = errors[0].get("title", "Delivery failed") if errors else None
                await _service_rpc("record_whatsapp_delivery", {
                    "p_provider_message_id": status.get("id", ""),
                    "p_status": provider_status,
                    "p_error_message": description,
                })
                updates.append(provider_status)
    return {"ok": True, "updated": len(updates)}

