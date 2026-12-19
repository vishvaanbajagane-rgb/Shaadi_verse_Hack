import base64
import json
import os
from decimal import Decimal

import boto3
from botocore.exceptions import ClientError

dynamodb = boto3.resource("dynamodb")
seats_table = dynamodb.Table(os.environ["SEATS_TABLE"])
jobs_table = dynamodb.Table(os.environ["JOBS_TABLE"])
ses = boto3.client("sesv2")
bedrock = boto3.client("bedrock-runtime")
secrets = boto3.client("secretsmanager")


def decimal_default(value):
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral() else float(value)
    raise TypeError


def response(status, body, cors_origin="*"):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "access-control-allow-origin": cors_origin},
        "body": json.dumps(body, default=decimal_default),
    }


def claims(event):
    return (((event.get("requestContext") or {}).get("authorizer") or {}).get("jwt") or {}).get("claims", {})


def body(event):
    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode()
    return json.loads(raw)


def handle_seating(payload):
    table_id = str(payload.get("tableId"))
    seat = str(payload.get("seat"))
    booking_id = payload.get("bookingId") or "pending"
    seats_table.put_item(
        Item={"PK": f"TABLE#{table_id}", "SK": f"SEAT#{seat}", "bookingId": booking_id},
        ConditionExpression="attribute_not_exists(SK)",
    )
    return {"reserved": True, "tableId": table_id, "seat": seat}


def handle_solve(payload):
    invoker = boto3.client("lambda")
    invocation = invoker.invoke(
        FunctionName=os.environ["SOLVER_FUNCTION_NAME"],
        InvocationType="RequestResponse",
        Payload=json.dumps(payload).encode(),
    )
    result = json.loads(invocation["Payload"].read())
    job_id = payload.get("jobId") or "latest"
    jobs_table.put_item(Item={"PK": f"JOB#{job_id}", "SK": "LATEST", "result": result})
    return result


def handle_bedrock(payload):
    model_id = os.environ["BEDROCK_MODEL_ID"]
    prompt = payload.get("prompt", "")
    result = bedrock.converse(
        modelId=model_id,
        messages=[{"role": "user", "content": [{"text": prompt[:12000]}]}],
        inferenceConfig={"maxTokens": 700, "temperature": 0.2},
    )
    text = "".join(part.get("text", "") for part in result["output"]["message"]["content"])
    return {"text": text}


def handle_email(payload):
    if not os.environ.get("SES_SENDER"):
        raise RuntimeError("SES_SENDER is not configured")
    ses.send_email(
        FromEmailAddress=os.environ["SES_SENDER"],
        Destination={"ToAddresses": [payload["to"]]},
        Content={
            "Simple": {
                "Subject": {"Data": payload.get("subject", "ShaadiVerse update")},
                "Body": {"Text": {"Data": payload.get("body", "")}},
            }
        },
    )
    return {"sent": True}


def handle_secret(payload):
    name = payload.get("name")
    if not name or name not in (os.environ.get("APP_SECRET_ARN"), os.environ.get("APP_SECRET_NAME")):
        raise PermissionError("Secret name is not allowlisted")
    secrets.get_secret_value(SecretId=name)
    return {"secretAvailable": True}


def handler(event, context):
    path = event.get("rawPath", "")
    method = event.get("requestContext", {}).get("http", {}).get("method", "")
    if path == "/health":
        return response(200, {"ok": True, "service": "shaadiverse"})

    try:
        payload = body(event)
        if path == "/seating/reserve" and method == "POST":
            return response(200, handle_seating(payload))
        if path == "/solver" and method == "POST":
            return response(200, handle_solve(payload))
        if path == "/ai" and method == "POST":
            return response(200, handle_bedrock(payload))
        if path == "/email" and method == "POST":
            return response(200, handle_email(payload))
        if path == "/secret/status" and method == "POST":
            return response(200, handle_secret(payload))
        if path == "/aws/status":
            return response(200, {
                "authenticated": bool(claims(event)),
                "groups": claims(event).get("cognito:groups", ""),
                "services": ["Cognito", "API Gateway", "Lambda", "DynamoDB", "Bedrock", "SES", "Secrets Manager", "EventBridge", "CloudWatch"],
            })
        return response(404, {"error": "Route not found"})
    except (ClientError, json.JSONDecodeError, KeyError, RuntimeError, PermissionError) as error:
        return response(400, {"error": str(error)})
