# ShaadiVerse AWS deployment

This deployment uses AWS SAM/CloudFormation to provide:

- Amazon Cognito user pool and groups
- API Gateway HTTP API and Cognito JWT authorizer
- Lambda API, solver, and warmer
- DynamoDB seats and jobs tables
- Amazon Bedrock invocation
- SES v2 email
- Secrets Manager application secret
- EventBridge schedules
- CloudWatch Lambda error alarm
- Lambda provisioned concurrency

## Prerequisites

1. AWS CLI configured with an authorized account and region.
2. AWS SAM CLI.
3. A verified SES sender identity or domain in the deployment region.
4. Access to the selected Bedrock model.
5. Choose a globally unique Cognito domain prefix.

## Deploy

From the project root:

```powershell
sam build --template-file aws/template.yaml
sam deploy --template-file aws/template.yaml --guided
```

Use the deployed Cognito pool/client/API outputs to create the project `.env`:

```dotenv
VITE_AWS_MODE=true
VITE_AWS_API_URL=<ApiUrl>
VITE_COGNITO_DOMAIN=https://<CognitoDomain>
VITE_COGNITO_CLIENT_ID=<CognitoClientId>
```

The Cognito callback URL is `FrontendOrigin`. Redeploy or update the Cognito client if the frontend origin changes.

## Implemented routes

- `GET /health` - public health check
- `GET /aws/status` - Cognito/API status
- `POST /seating/reserve` - conditional DynamoDB seat reservation
- `POST /solver` - invokes the solver Lambda
- `POST /ai` - Bedrock `Converse`
- `POST /email` - SES v2 email
- `POST /secret/status` - allowlisted Secrets Manager availability check

Protected routes require a Cognito `id_token` bearer token. `/health` is public.

## Notes

- The supplied solver is replaced with a deployable greedy fallback; production seating rules and OR-Tools should be ported into `aws/lambdas/solver/app.py`.
- EventBridge invokes both the API Lambda and dedicated warmer.
- Provisioned concurrency is enabled on the API alias; API Gateway integration and alias behavior should be verified during SAM deployment.
- Secrets Manager stores the application secret and never exposes it to Vite.
- Bedrock, SES, WhatsApp, and Meta credentials require account/product approval and region support.
- This is an AWS parallel backend. Full DynamoDB parity and removal of Supabase require porting the remaining app data calls and schema.
