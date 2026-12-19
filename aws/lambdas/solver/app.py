import json


def handler(event, context):
    payload = event if isinstance(event, dict) else json.loads(event)
    guests = payload.get("guests", [])
    tables = payload.get("tables", list(range(1, 41)))
    assignments = []
    for index, guest in enumerate(guests):
        table = tables[index % len(tables)] if tables else None
        assignments.append({"guest": guest, "table": table})
    return {"status": "GREEDY_FALLBACK", "assignments": assignments}
