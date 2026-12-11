// Strava for Experiment 003, locked to one athlete.
//
// - Strava sign-in needs the app's client secret, so the exchange happens here, not in the page.
// - Only STRAVA_ATHLETE_ID may connect: anyone else's token is revoked on the spot.
// - Tokens live in an AES-GCM encrypted, HttpOnly cookie: page scripts can't read them, and
//   nothing is stored server-side.
// - State-changing requests must come from this site (Origin check, SameSite=Strict cookie).

export interface Env {
  STRAVA_CLIENT_ID: string;
  STRAVA_CLIENT_SECRET: string;
  STRAVA_ATHLETE_ID: string;
  SESSION_KEY: string;
}

interface Session {
  /** Access token, refresh token, expiry (unix s), athlete id, first name. */
  a: string;
  r: string;
  e: number;
  id: string;
  n: string;
}

const STRAVA = "https://www.strava.com";
const SESSION = "strava_session";
const STATE = "strava_state";
const RETURN = "/experiment-003/";
const MAX_GPX = 25 * 1024 * 1024;

const configured = (env: Env) => !!(env.STRAVA_CLIENT_ID && env.STRAVA_CLIENT_SECRET && env.STRAVA_ATHLETE_ID && env.SESSION_KEY);

function json(body: unknown, status = 200, headers: HeadersInit = {}) {
  const h = new Headers(headers);
  h.set("content-type", "application/json");
  h.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status, headers: h });
}

function readCookie(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function sessionCookie(value: string, maxAge = 60 * 60 * 24 * 180) {
  return `${SESSION}=${value}; Path=/api/strava; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

// ---------- Encryption ----------
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromBase64Url(text: string) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function key(env: Env) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(env.SESSION_KEY));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(session: Session, env: Env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), encoder.encode(JSON.stringify(session))));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return toBase64Url(out);
}

async function open(request: Request, env: Env): Promise<Session | null> {
  const value = readCookie(request, SESSION);
  if (!value) return null;
  try {
    const bytes = fromBase64Url(value);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await key(env), bytes.slice(12));
    const session = JSON.parse(decoder.decode(plain)) as Session;
    // The allow-list is checked on every use, so changing it locks out old sessions.
    return session.id === String(env.STRAVA_ATHLETE_ID) ? session : null;
  } catch {
    return null;
  }
}

// ---------- Strava calls ----------
async function token(env: Env, params: Record<string, string>) {
  const body = new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, ...params });
  const res = await fetch(`${STRAVA}/oauth/token`, { method: "POST", body });
  if (!res.ok) throw new Error(`Strava sign-in failed (${res.status})`);
  return (await res.json()) as { access_token: string; refresh_token: string; expires_at: number; athlete?: { id: number; firstname?: string } };
}

async function deauthorize(accessToken: string) {
  await fetch(`${STRAVA}/oauth/deauthorize`, { method: "POST", body: new URLSearchParams({ access_token: accessToken }) }).catch(() => {});
}

/** A session with an access token good for at least two more minutes. */
async function fresh(session: Session, env: Env): Promise<{ session: Session; refreshed: boolean }> {
  if (session.e > Date.now() / 1000 + 120) return { session, refreshed: false };
  const t = await token(env, { grant_type: "refresh_token", refresh_token: session.r });
  return { session: { ...session, a: t.access_token, r: t.refresh_token, e: t.expires_at }, refreshed: true };
}

function sameOrigin(request: Request) {
  return request.headers.get("origin") === new URL(request.url).origin;
}

// ---------- Routes ----------
export async function handleStrava(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;

  if (path === "/api/strava/status" && method === "GET") {
    if (!configured(env)) return json({ connected: false, configured: false });
    const session = await open(request, env);
    return json(session ? { connected: true, name: session.n, configured: true } : { connected: false, configured: true });
  }
  if (!configured(env)) return json({ error: "Strava isn't set up on this site yet." }, 503);

  if (path === "/api/strava/connect" && method === "GET") {
    const state = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const authorize = new URL(`${STRAVA}/oauth/authorize`);
    authorize.search = new URLSearchParams({
      client_id: env.STRAVA_CLIENT_ID,
      redirect_uri: `${url.origin}/api/strava/callback`,
      response_type: "code",
      approval_prompt: "auto",
      scope: "read,activity:write",
      state,
    }).toString();
    return new Response(null, {
      status: 302,
      headers: { location: authorize.toString(), "set-cookie": `${STATE}=${state}; Path=/api/strava; HttpOnly; Secure; SameSite=Lax; Max-Age=600` },
    });
  }

  if (path === "/api/strava/callback" && method === "GET") {
    const state = url.searchParams.get("state");
    const expected = readCookie(request, STATE);
    if (!state || !expected || state !== expected) return new Response("This sign-in link has expired. Start again from the ride page.", { status: 400 });
    const clearState = `${STATE}=; Path=/api/strava; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
    const code = url.searchParams.get("code");
    if (!code || url.searchParams.get("error")) {
      return new Response(null, { status: 302, headers: { location: `${RETURN}?strava=cancelled`, "set-cookie": clearState } });
    }
    const t = await token(env, { grant_type: "authorization_code", code });
    if (!t.athlete || String(t.athlete.id) !== String(env.STRAVA_ATHLETE_ID)) {
      await deauthorize(t.access_token);
      return new Response("This Strava account can't connect to this site.", { status: 403, headers: { "set-cookie": clearState, "content-type": "text/plain" } });
    }
    if (!(url.searchParams.get("scope") ?? "").includes("activity:write")) {
      await deauthorize(t.access_token);
      return new Response(null, { status: 302, headers: { location: `${RETURN}?strava=scope`, "set-cookie": clearState } });
    }
    const session: Session = { a: t.access_token, r: t.refresh_token, e: t.expires_at, id: String(t.athlete.id), n: t.athlete.firstname ?? "" };
    const headers = new Headers({ location: `${RETURN}?strava=connected` });
    headers.append("set-cookie", clearState);
    headers.append("set-cookie", sessionCookie(await seal(session, env)));
    return new Response(null, { status: 302, headers });
  }

  // Everything below changes something or spends the token: same site only, signed in only.
  if (method === "POST" && !sameOrigin(request)) return json({ error: "Not allowed" }, 403);
  const current = await open(request, env);
  if (!current) return json({ error: "Connect Strava first." }, 401);

  if (path === "/api/strava/disconnect" && method === "POST") {
    await deauthorize(current.a);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  if (path === "/api/strava/upload" && method === "POST") {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_GPX) return json({ error: "That ride file is too large." }, 413);
    let body: { gpx?: string; name?: string; description?: string; externalId?: string };
    try {
      body = await request.json();
    } catch {
      return json({ error: "Bad request" }, 400);
    }
    if (!body.gpx || typeof body.gpx !== "string" || body.gpx.length > MAX_GPX || !body.gpx.includes("<gpx")) return json({ error: "Missing ride file" }, 400);
    const { session, refreshed } = await fresh(current, env);
    const form = new FormData();
    form.set("file", new Blob([body.gpx], { type: "application/gpx+xml" }), "ride.gpx");
    form.set("data_type", "gpx");
    form.set("trainer", "1");
    form.set("name", String(body.name ?? "Virtual ride").slice(0, 120));
    form.set("description", String(body.description ?? "").slice(0, 1000));
    if (body.externalId) form.set("external_id", String(body.externalId).slice(0, 80));
    const res = await fetch(`${STRAVA}/api/v3/uploads`, { method: "POST", headers: { authorization: `Bearer ${session.a}` }, body: form });
    const result = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
    const headers: HeadersInit = refreshed ? { "set-cookie": sessionCookie(await seal(session, env)) } : {};
    if (!res.ok || !result.id) return json({ error: result.error ?? `Strava refused the upload (${res.status})` }, 502, headers);
    return json({ id: result.id }, 200, headers);
  }

  const status = path.match(/^\/api\/strava\/upload\/(\d+)$/);
  if (status && method === "GET") {
    const { session, refreshed } = await fresh(current, env);
    const auth = { authorization: `Bearer ${session.a}` };
    const res = await fetch(`${STRAVA}/api/v3/uploads/${status[1]}`, { headers: auth });
    const result = (await res.json().catch(() => ({}))) as { activity_id?: number; error?: string | null; status?: string };
    if (result.activity_id) {
      // Mark it as a virtual ride (uploads can't set the sport type themselves).
      await fetch(`${STRAVA}/api/v3/activities/${result.activity_id}`, {
        method: "PUT",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ sport_type: "VirtualRide", trainer: true }),
      }).catch(() => {});
    }
    const headers: HeadersInit = refreshed ? { "set-cookie": sessionCookie(await seal(session, env)) } : {};
    return json({ activityId: result.activity_id ?? null, error: result.error ?? null, status: result.status ?? "" }, 200, headers);
  }

  return json({ error: "Not found" }, 404);
}
