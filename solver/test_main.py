import unittest
from unittest.mock import patch

from fastapi import HTTPException
import httpx

from solver import main as solver_service
from solver.main import NewBooking, Preferences, SeparatePair, SolveRequest, TableOption, _solve_options


def table_option(table_id, **overrides):
    values = {
        "id": table_id,
        "side": "Bride" if table_id <= 25 else "Groom",
        "zone_id": "stage",
        "temperature_c": 24,
        "available_seats": 10,
        "available_seat_numbers": list(range(1, 11)),
    }
    values.update(overrides)
    return TableOption(**values)


def booking(**overrides):
    values = {
        "family": "Sample Family",
        "rep": "Guest",
        "phone": "1234567890",
        "side": "Bride",
        "guest_names": ["Guest One"],
        "preferences": Preferences(),
    }
    values.update(overrides)
    return NewBooking(**values)


class SeatingSolverTests(unittest.TestCase):
    def test_assignment_uses_only_free_seat_numbers(self):
        table = table_option(1, available_seats=2, available_seat_numbers=[5, 7])
        request = SolveRequest(
            booking=booking(guest_names=["A", "B"]),
            tables=[table],
        )

        result = _solve_options(request)

        self.assertEqual(result[0]["seats"], [105, 107])

    def test_wheelchair_booking_requires_verified_and_available_accessible_seat(self):
        table = table_option(
            1,
            available_seats=2,
            available_seat_numbers=[1, 5],
            accessible_seat_numbers=[5],
            step_free_route=True,
            circulation_clearance_cm=90,
        )
        request = SolveRequest(
            booking=booking(preferences=Preferences(wheelchair_required=True)),
            tables=[table],
        )

        self.assertIn(105, _solve_options(request)[0]["seats"])

        unavailable = table.model_copy(update={"available_seat_numbers": [1], "available_seats": 1})
        with self.assertRaises(HTTPException):
            _solve_options(SolveRequest(
                booking=booking(preferences=Preferences(wheelchair_required=True)),
                tables=[unavailable],
            ))

    def test_family_separation_and_side_are_hard_constraints(self):
        blocked = table_option(1, occupied_families=["Uncle A"])
        available = table_option(2, temperature_c=31)
        wrong_side = table_option(21, side="Groom")
        request = SolveRequest(
            booking=booking(family="Uncle B"),
            tables=[blocked, available, wrong_side],
            separate_families=[SeparatePair(family_a="Uncle A", family_b="Uncle B")],
        )

        result = _solve_options(request)

        self.assertEqual([option["table_id"] for option in result], [2])

    def test_cooler_preference_ranks_cooler_valid_zone_first(self):
        warm = table_option(1, temperature_c=31)
        cool = table_option(2, temperature_c=20)
        request = SolveRequest(
            booking=booking(preferences=Preferences(temperature_preference="cooler")),
            tables=[warm, cool],
            alternatives=2,
        )

        result = _solve_options(request)

        self.assertEqual(result[0]["table_id"], 2)

    def test_configured_individual_guests_are_never_seated_together(self):
        occupied = table_option(1, occupied_guest_names=["Uncle One"])
        other = table_option(2)
        request = SolveRequest(
            booking=booking(guest_names=["Uncle Two"]),
            tables=[occupied, other],
            separate_guests=[SeparatePair(family_a="Uncle One", family_b="Uncle Two")],
        )

        result = _solve_options(request)

        self.assertEqual([option["table_id"] for option in result], [2])


class SolverApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_health_route_reports_solver(self):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=solver_service.app),
            base_url="http://test",
        ) as client:
            response = await client.get("/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["solver"], "ortools-cp-sat")

    async def test_solver_route_rejects_anonymous_requests(self):
        request = SolveRequest(booking=booking(), tables=[table_option(1)])
        with patch.object(solver_service, "SUPABASE_URL", "https://example.supabase.co"), patch.object(
            solver_service, "SUPABASE_ANON_KEY", "publishable-test-key"
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=solver_service.app),
                base_url="http://test",
            ) as client:
                response = await client.post("/solve", json=request.model_dump(mode="json"))

        self.assertEqual(response.status_code, 401)

    async def test_whatsapp_route_reports_missing_configuration_without_sending(self):
        request = {
            "request_reference": "EX-ABCDEF123456",
            "booking_code": "WED-12345678",
            "phone": "+14155550123",
        }
        with patch.object(solver_service, "SUPABASE_URL", "https://example.supabase.co"), patch.object(
            solver_service, "SUPABASE_SERVICE_ROLE_KEY", ""
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=solver_service.app),
                base_url="http://test",
            ) as client:
                response = await client.post("/whatsapp/exchanges/dispatch", json=request)

        self.assertEqual(response.status_code, 503)
        self.assertIn("SUPABASE_SERVICE_ROLE_KEY", response.json()["detail"])

    async def test_webhook_rejects_invalid_meta_signature(self):
        config = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "server-key",
            "WHATSAPP_ACCESS_TOKEN": "server-token",
            "WHATSAPP_PHONE_NUMBER_ID": "12345",
            "FRONTEND_PUBLIC_URL": "https://wedding.example",
            "WHATSAPP_APP_SECRET": "meta-app-secret",
            "WHATSAPP_VERIFY_TOKEN": "verify-token",
            "WHATSAPP_TEMPLATES": {
                "exchange_request": "exchange_request",
                "exchange_declined": "exchange_declined",
                "exchange_confirmed": "exchange_confirmed",
            },
        }
        with patch.multiple(solver_service, **config):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=solver_service.app),
                base_url="http://test",
            ) as client:
                response = await client.post(
                    "/whatsapp/webhook",
                    content=b'{"entry":[]}',
                    headers={"x-hub-signature-256": "sha256=invalid"},
                )

        self.assertEqual(response.status_code, 403)


class WhatsAppMessageTests(unittest.TestCase):
    def test_template_message_contains_ref_only_in_portal_link(self):
        with patch.object(solver_service, "WHATSAPP_TEMPLATES", {
            "exchange_request": "approved_request",
            "exchange_declined": "approved_declined",
            "exchange_confirmed": "approved_confirmed",
        }), patch.object(solver_service, "FRONTEND_PUBLIC_URL", "https://wedding.example"):
            result = solver_service._template_message({
                "id": "01234567-89ab-cdef-0123-456789abcdef",
                "request_reference": "EX-ABCDEF123456",
                "notification_type": "exchange_request",
                "template_name": "exchange_request",
                "recipient_phone": "+14155550123",
                "template_params": ["Receiver", "Requester", "08", "15", "EX-ABCDEF123456"],
            })

        self.assertEqual(result["to"], "14155550123")
        self.assertEqual(result["template"]["name"], "approved_request")
        self.assertEqual(
            result["template"]["components"][0]["parameters"][-1]["text"],
            "https://wedding.example/?exchange=EX-ABCDEF123456",
        )
        self.assertNotIn("booking_code", str(result))

    def test_template_message_rejects_local_number_without_country_code(self):
        with patch.object(solver_service, "WHATSAPP_TEMPLATES", {
            "exchange_request": "approved_request",
            "exchange_declined": "approved_declined",
            "exchange_confirmed": "approved_confirmed",
        }), patch.object(solver_service, "FRONTEND_PUBLIC_URL", "https://wedding.example"):
            with self.assertRaisesRegex(ValueError, "international country code"):
                solver_service._template_message({
                    "id": "01234567-89ab-cdef-0123-456789abcdef",
                    "request_reference": "EX-ABCDEF123456",
                    "notification_type": "exchange_request",
                    "template_name": "exchange_request",
                    "recipient_phone": "4155550123",
                    "template_params": ["Receiver", "Requester", "08", "15", "EX-ABCDEF123456"],
                })


if __name__ == "__main__":
    unittest.main()
