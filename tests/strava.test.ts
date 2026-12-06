import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleStrava, type Env } from "../worker/strava.ts";

const ORIGIN = "https://example.test";
const env: Env = { STRAVA_CLIENT_ID: "123", STRAVA_CLIENT_SECRET: "shh", STRAVA_ATHLETE_ID: "42", SESSION_KEY: "a-long-random-session-key" };

let calls: { url: string; init?: RequestInit }[] = [];
let responder: (url: string, init?: RequestInit) => Response;
beforeEach(() => {
  calls = [];
  responder = () => new Response("{}", { status: 404 });
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, init });
    return responder(url, init);
  }) as typeof fetch;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const cookieOf = (res: Response, name: string) => {
  const all = res.headers.getSetCookie();
  const line = all.find((c) => c.startsWith(`${name}=`));
  return line ? line.split(";")[0].slice(name.length + 1) : null;
};

async function connect(athleteId: number, expiresIn = 3600) {
  responder = (url) =>
    url.includes("/oauth/token")
      ? json({ access_token: "ACCESS-1", refresh_token: "REFRESH-1", expires_at: Math.floor(Date.now() / 1000) + expiresIn, athlete: { id: athleteId, firstname: "Pat" } })
      : json({});
  const res = await handleStrava(
    new Request(`${ORIGIN}/api/strava/callback?code=abc&state=s1&scope=read,activity:write`, { headers: { cookie: "strava_state=s1" } }),
    env,
  );
  return res;
}

test("connect redirects to Strava with a state cookie", async () => {
  const res = await handleStrava(new Request(`${ORIGIN}/api/strava/connect`), env);
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("location")!);
  assert.equal(location.hostname, "www.strava.com");
  assert.equal(location.searchParams.get("redirect_uri"), `${ORIGIN}/api/strava/callback`);
  assert.ok(location.searchParams.get("scope")!.includes("activity:write"));
  assert.equal(cookieOf(res, "strava_state"), location.searchParams.get("state"));
});

test("callback with a mismatched state is refused", async () => {
  const res = await handleStrava(new Request(`${ORIGIN}/api/strava/callback?code=abc&state=evil`, { headers: { cookie: "strava_state=s1" } }), env);
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test("another athlete is deauthorised and gets no session", async () => {
  const res = await connect(999);
  assert.equal(res.status, 403);
  assert.equal(cookieOf(res, "strava_session"), null);
  assert.ok(calls.some((c) => c.url.includes("/oauth/deauthorize")));
});

test("the allowed athlete gets an encrypted session cookie", async () => {
  const res = await connect(42);
  assert.equal(res.status, 302);
  const cookie = cookieOf(res, "strava_session")!;
  assert.ok(cookie);
  assert.ok(!cookie.includes("ACCESS") && !cookie.includes("REFRESH"));
  const line = res.headers.getSetCookie().find((c) => c.startsWith("strava_session="))!;
  assert.match(line, /HttpOnly/);
  assert.match(line, /Secure/);
  assert.match(line, /SameSite=Strict/);
  const status = await handleStrava(new Request(`${ORIGIN}/api/strava/status`, { headers: { cookie: `strava_session=${cookie}` } }), env);
  assert.deepEqual(await status.json(), { connected: true, name: "Pat", configured: true });
});

test("a tampered cookie is not a session", async () => {
  const cookie = cookieOf(await connect(42), "strava_session")!;
  const bad = cookie.slice(0, -3) + (cookie.endsWith("A") ? "BBB" : "AAA");
  const status = await handleStrava(new Request(`${ORIGIN}/api/strava/status`, { headers: { cookie: `strava_session=${bad}` } }), env);
  assert.equal(((await status.json()) as any).connected, false);
});

test("upload from another origin is refused", async () => {
  const cookie = cookieOf(await connect(42), "strava_session")!;
  const res = await handleStrava(
    new Request(`${ORIGIN}/api/strava/upload`, { method: "POST", headers: { cookie: `strava_session=${cookie}`, origin: "https://evil.test", "content-type": "application/json" }, body: "{}" }),
    env,
  );
  assert.equal(res.status, 403);
});

test("upload with an expired token refreshes, uploads and re-sets the cookie", async () => {
  const cookie = cookieOf(await connect(42, -10), "strava_session")!;
  calls = [];
  responder = (url) => {
    if (url.includes("/oauth/token")) return json({ access_token: "ACCESS-2", refresh_token: "REFRESH-2", expires_at: Math.floor(Date.now() / 1000) + 3600 });
    if (url.includes("/api/v3/uploads")) return json({ id: 777, status: "Your activity is still being processed." }, 201);
    return json({});
  };
  const res = await handleStrava(
    new Request(`${ORIGIN}/api/strava/upload`, {
      method: "POST",
      headers: { cookie: `strava_session=${cookie}`, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ gpx: "<gpx></gpx>", name: "Ride", description: "Nice", externalId: "exp004-1" }),
    }),
    env,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: 777 });
  assert.ok(calls[0].url.includes("/oauth/token"));
  const upload = calls.find((c) => c.url.includes("/api/v3/uploads"))!;
  assert.equal((upload.init!.headers as Record<string, string>).authorization, "Bearer ACCESS-2");
  const form = upload.init!.body as FormData;
  assert.equal(form.get("data_type"), "gpx");
  assert.equal(form.get("trainer"), "1");
  assert.ok(cookieOf(res, "strava_session"));
});

test("upload without a session is unauthorised", async () => {
  const res = await handleStrava(new Request(`${ORIGIN}/api/strava/upload`, { method: "POST", headers: { origin: ORIGIN }, body: "{}" }), env);
  assert.equal(res.status, 401);
});

test("missing configuration reports not configured", async () => {
  const res = await handleStrava(new Request(`${ORIGIN}/api/strava/status`), {} as Env);
  assert.deepEqual(await res.json(), { connected: false, configured: false });
});
