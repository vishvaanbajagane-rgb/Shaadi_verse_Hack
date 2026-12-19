import json
import os


def handler(event, context):
    return {
        "statusCode": 200,
        "body": json.dumps({
            "warmed": os.environ.get("AWS_LAMBDA_FUNCTION_NAME"),
            "requestId": getattr(context, "aws_request_id", None),
        }),
    }
