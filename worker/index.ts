// The site's Cloudflare Worker. Everything is static files except /api/*, which only serves
// Strava for Experiment 003 (see strava.ts).
import { handleStrava, type Env } from "./strava";

interface Bindings extends Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/strava/")) {
      try {
        return await handleStrava(request, env);
      } catch (error) {
        console.error("Strava error", error);
        return new Response(JSON.stringify({ error: "Strava couldn't be reached. Try again." }), { status: 502, headers: { "content-type": "application/json" } });
      }
    }
    if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
