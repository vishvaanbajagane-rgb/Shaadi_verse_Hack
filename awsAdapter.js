const AWS_API_URL = (import.meta.env.VITE_AWS_API_URL || "").replace(/\/$/, "");
const COGNITO_DOMAIN = (import.meta.env.VITE_COGNITO_DOMAIN || "").replace(/\/$/, "");
const COGNITO_CLIENT_ID = (import.meta.env.VITE_COGNITO_CLIENT_ID || "");
const AWS_MODE = (import.meta.env.VITE_AWS_MODE || "").toLowerCase() === "true";

const bytesToBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function awsEnabled() {
  return AWS_MODE && Boolean(AWS_API_URL);
}

export function awsIdToken() {
  try {
    return JSON.parse(sessionStorage.getItem("shaadiverse-cognito") || "{}").id_token || "";
  } catch {
    return "";
  }
}

export async function awsLogin() {
  if (!COGNITO_DOMAIN || !COGNITO_CLIENT_ID) throw new Error("Cognito domain/client ID are not configured.");
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = bytesToBase64Url(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = bytesToBase64Url(new Uint8Array(digest));
  sessionStorage.setItem("shaadiverse-pkce", verifier);
  const redirectUri = window.location.origin + window.location.pathname;
  const params = new URLSearchParams({
    client_id: COGNITO_CLIENT_ID,
    response_type: "code",
    scope: "openid email profile",
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  window.location.assign(`${COGNITO_DOMAIN}/oauth2/authorize?${params}`);
}

export async function awsHandleCallback() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (!code) return;
  const verifier = sessionStorage.getItem("shaadiverse-pkce");
  if (!verifier) throw new Error("Cognito PKCE verifier is missing.");
  const redirectUri = window.location.origin + window.location.pathname;
  const response = await fetch(`${COGNITO_DOMAIN}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: COGNITO_CLIENT_ID,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  if (!response.ok) throw new Error(`Cognito token exchange failed (${response.status}).`);
  const tokens = await response.json();
  sessionStorage.setItem("shaadiverse-cognito", JSON.stringify(tokens));
  sessionStorage.removeItem("shaadiverse-pkce");
  window.history.replaceState({}, "", redirectUri);
}

export async function awsRequest(path, options = {}) {
  if (!AWS_API_URL) throw new Error("VITE_AWS_API_URL is not configured.");
  const token = awsIdToken();
  const response = await fetch(`${AWS_API_URL}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `AWS request failed (${response.status}).`);
  return data;
}

export const awsApi = {
  status: () => awsRequest("/aws/status"),
  health: () => awsRequest("/health"),
  reserveSeat: (tableId, seat, bookingId) => awsRequest("/seating/reserve", {
    method: "POST", body: JSON.stringify({ tableId, seat, bookingId }),
  }),
  solve: (payload) => awsRequest("/solver", { method: "POST", body: JSON.stringify(payload) }),
  bedrock: (prompt) => awsRequest("/ai", { method: "POST", body: JSON.stringify({ prompt }) }),
  email: (payload) => awsRequest("/email", { method: "POST", body: JSON.stringify(payload) }),
};
