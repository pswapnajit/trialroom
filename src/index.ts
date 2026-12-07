// Trial Room: a Cloudflare Worker in front of the Clothsy AI try-on API.
//
//   GET  /v1/status              credits left, today's live try-ons and the caps, the sample catalogue
//   POST /v1/images              upload a shopper photo or garment (raw JPEG/PNG body) -> Clothsy image id
//   POST /v1/tryons              start a try-on (sync, ~45 s wait); saved results for sample pairs come back instantly
//   GET  /v1/tryons/:id          poll a try-on the sync wait didn't finish
//   GET  /v1/results/:id         the result image, served from our own storage (same origin, so the page can measure it)
//
// The Clothsy key stays here. Every result is copied into KV: shopper results expire after 24 hours,
// results for the sample people are kept so visitors can see them without spending credits.

import { SAMPLES, sampleGarment, samplePerson, type Sample } from "./samples.ts";

export interface Env {
  ASSETS: Fetcher;
  DATA: KVNamespace;
  CLOTHSY_API_KEY: string;
  DAILY_CAP?: string;
  PER_IP_CAP?: string;
}

const API = "https://api.clothsyai.fabricvton.com/api/v1";
const DAY = 86_400;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = "ERROR") { super(message); }
}

// Plain-language versions of Clothsy's error codes, for the shopper.
export const FRIENDLY: Record<string, string> = {
  PERSON_PHOTO_REJECTED: "The try-on engine couldn't find exactly one adult in the photo. Use a photo of just you, facing the camera.",
  IMAGE_REJECTED: "That image can't be used for a try-on. Try a clearer photo.",
  GARMENT_REJECTED: "This item can't be tried on virtually. Pick a single garment photographed on its own.",
  IMAGE_DOWNLOAD_FAILED: "The garment image couldn't be downloaded. Use a direct link to a JPEG or PNG, or upload the file.",
  INVALID_IMAGE_URL: "That link isn't usable. It must be a public https:// link to an image.",
  UNSUPPORTED_IMAGE: "Only JPEG and PNG images work.",
  IMAGE_TOO_LARGE: "That image is over 4 MB.",
  INVALID_IMAGE_ID: "Your uploaded photo has expired (they last 24 hours). Upload it again.",
  INSUFFICIENT_CREDITS: "The demo has used all its try-on credits. Saved results still work.",
  RATE_LIMITED: "Too many try-ons at once. Wait a few seconds and press Try on again.",
  UNAVAILABLE: "The try-on service is briefly unavailable. Try again in a minute.",
  START_FAILED: "The try-on couldn't start, and no credit was used. Try again.",
  INTERNAL_ERROR: "The try-on service had an error. Try again.",
};

// Clothsy's errors page: retry 429, 500, 502 (START_FAILED) and 503 with the same Idempotency-Key, honouring
// Retry-After. When several looks start together, some starts are turned away until earlier ones finish, so
// we keep retrying for up to RETRY_BUDGET_MS. Safe: GETs change nothing, and a reused key is never charged twice.
const TRANSIENT = new Set([429, 500, 502, 503, 504]);
const RETRY_BUDGET_MS = 45_000;

async function clothsy(env: Env, path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const headers = { authorization: `Bearer ${env.CLOTHSY_API_KEY}`, ...(init.headers as Record<string, string>) };
  const retryable = !init.method || init.method === "GET" || "idempotency-key" in headers;
  const t0 = Date.now();
  let r: Response;
  for (let attempt = 0; ; attempt++) {
    r = await fetch(API + path, { ...init, headers });
    if (!TRANSIENT.has(r.status) || !retryable) break;
    const after = Number(r.headers.get("retry-after"));
    const wait = Math.min(15_000, after > 0 ? after * 1000 : 1500 * 2 ** Math.min(attempt, 3)) + Math.random() * 500;
    if (Date.now() - t0 + wait > RETRY_BUDGET_MS) break;
    await r.body?.cancel();
    await new Promise((ok) => setTimeout(ok, wait));
  }
  const text = await r.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = { error: text.slice(0, 200) }; }
  if (r.status >= 400) {
    const code = body?.code ?? `HTTP_${r.status}`;
    throw new HttpError(r.status, FRIENDLY[code] ?? (r.status >= 500 ? FRIENDLY.UNAVAILABLE : body?.error ?? "Try-on failed"), code);
  }
  return { status: r.status, body };
}

const today = () => new Date().toISOString().slice(0, 10);
async function count(env: Env, key: string): Promise<number> {
  return Number((await env.DATA.get(key)) ?? 0);
}
async function bump(env: Env, key: string) {
  await env.DATA.put(key, String((await count(env, key)) + 1), { expirationTtl: 2 * DAY });
}

/** Copies a result image into KV so it outlives Clothsy's 24-hour link and is served from our origin. */
async function keepResult(env: Env, id: string, resultUrl: string, keep: boolean) {
  const r = await fetch(resultUrl);
  if (!r.ok) throw new HttpError(502, "Couldn't fetch the finished image");
  const type = r.headers.get("content-type") ?? "image/jpeg";
  await env.DATA.put(`img:${id}`, await r.arrayBuffer(), { metadata: { type }, ...(keep ? {} : { expirationTtl: DAY }) });
}

interface Look { id: string; ms: number; at: string }
const lookKey = (person: string, garment: string) => `look:${person}:${garment}`;

type Side = { sample?: string; imageId?: string; url?: string };
interface TryonRequest { person: Side; garment: Side; title?: string; key: string; fresh?: boolean }

function imageFields(side: Side, which: "person" | "garment", origin: string): Record<string, string> {
  if (side.sample) {
    const s: Sample | undefined = which === "person" ? samplePerson(side.sample) : sampleGarment(side.sample);
    if (!s) throw new HttpError(400, `Unknown sample ${side.sample}`);
    return { [`${which}ImageUrl`]: origin + s.path };
  }
  if (side.imageId && /^img_[\w.-]{10,600}$/.test(side.imageId)) return { [`${which}ImageId`]: side.imageId };
  if (side.url && /^https:\/\/[^\s]{4,2000}$/.test(side.url)) return { [`${which}ImageUrl`]: side.url };
  throw new HttpError(400, `Give the ${which} as a sample, an uploaded image or an https link`);
}

async function startTryon(env: Env, req: Request, origin: string) {
  const b = (await req.json()) as TryonRequest;
  if (!b?.person || !b?.garment || !/^[\w-]{8,128}$/.test(b.key ?? "")) throw new HttpError(400, "person, garment and key are required");
  const samplePair = b.person.sample && b.garment.sample ? lookKey(b.person.sample, b.garment.sample) : null;

  if (samplePair && !b.fresh) {
    const look = await env.DATA.get<Look>(samplePair, "json");
    if (look) return json({ status: "success", id: look.id, result: `/v1/results/${look.id}`, ms: look.ms, saved: true, at: look.at });
  }

  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  const cap = Number(env.DAILY_CAP ?? 8), perIp = Number(env.PER_IP_CAP ?? 4);
  const dayKey = `n:${today()}`, ipKey = `n:${today()}:${ip}`;
  if ((await count(env, dayKey)) >= cap) throw new HttpError(429, `Today's ${cap} live try-ons are used up (the demo runs on free credits). Saved results still work.`, "DAILY_CAP");
  if ((await count(env, ipKey)) >= perIp) throw new HttpError(429, `You've used your ${perIp} live try-ons for today. Saved results still work.`, "IP_CAP");

  const garmentSample = b.garment.sample ? sampleGarment(b.garment.sample) : undefined;
  const title = (b.title ?? garmentSample?.title ?? "").slice(0, 120);
  const body = { ...imageFields(b.person, "person", origin), ...imageFields(b.garment, "garment", origin), ...(title ? { title } : {}), consent: true };

  const t0 = Date.now();
  await bump(env, dayKey);
  await bump(env, ipKey);
  const { status, body: out } = await clothsy(env, "/tryons/sync", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": b.key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(110_000), // the ~45 s sync wait plus the retry budget
  });
  const ms = Date.now() - t0;
  if (status === 202) {
    await env.DATA.put(`pending:${out.id}`, JSON.stringify({ t0, samplePair }), { expirationTtl: DAY });
    return json({ status: "pending", id: out.id, startedAt: t0 });
  }
  return finish(env, out, ms, samplePair);
}

async function finish(env: Env, out: any, ms: number, samplePair: string | null) {
  if (out.status === "failed") return json({ status: "failed", id: out.id, message: out.message ?? "That try-on didn't finish. No credit was used." });
  await keepResult(env, out.id, out.resultUrl, !!samplePair);
  const at = new Date().toISOString();
  if (samplePair) await env.DATA.put(samplePair, JSON.stringify({ id: out.id, ms, at } satisfies Look));
  return json({ status: "success", id: out.id, result: `/v1/results/${out.id}`, ms, saved: false, at });
}

async function pollTryon(env: Env, id: string) {
  if (!/^[\w-]{8,64}$/.test(id)) throw new HttpError(400, "Bad try-on id");
  const pending = await env.DATA.get<{ t0: number; samplePair: string | null }>(`pending:${id}`, "json");
  if (!pending) throw new HttpError(404, "Unknown try-on");
  const { body: out } = await clothsy(env, `/tryons/${id}`);
  if (out.status === "pending") return json({ status: "pending", id, startedAt: pending.t0 });
  await env.DATA.delete(`pending:${id}`);
  return finish(env, out, Date.now() - pending.t0, pending.samplePair);
}

async function upload(env: Env, req: Request) {
  const type = req.headers.get("content-type") ?? "";
  if (!/^image\/(jpeg|png)$/.test(type)) throw new HttpError(400, "Send a JPEG or PNG");
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > 4 * 1024 * 1024) throw new HttpError(413, FRIENDLY.IMAGE_TOO_LARGE, "IMAGE_TOO_LARGE");
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  const key = `u:${today()}:${ip}`;
  if ((await count(env, key)) >= 30) throw new HttpError(429, "Too many uploads today.", "UPLOAD_CAP");
  await bump(env, key);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), type === "image/png" ? "photo.png" : "photo.jpg");
  const { body } = await clothsy(env, "/images", { method: "POST", body: form });
  return json({ id: body.id, expiresAt: body.expiresAt });
}

async function status(env: Env) {
  let credits: number | null = Number(await env.DATA.get("credits"));
  if (!(await env.DATA.get("credits"))) {
    try {
      credits = (await clothsy(env, "/account")).body.credits;
      await env.DATA.put("credits", String(credits), { expirationTtl: 60 });
    } catch { credits = null; }
  }
  const looks: Record<string, Look> = {};
  for (const p of SAMPLES.people) for (const g of SAMPLES.garments) {
    const l = await env.DATA.get<Look>(lookKey(p.id, g.id), "json");
    if (l) looks[`${p.id}:${g.id}`] = l;
  }
  return json({
    credits,
    today: await count(env, `n:${today()}`),
    cap: Number(env.DAILY_CAP ?? 8),
    perIp: Number(env.PER_IP_CAP ?? 4),
    samples: SAMPLES,
    looks,
  });
}

async function result(env: Env, id: string) {
  const { value, metadata } = await env.DATA.getWithMetadata<{ type: string }>(`img:${id}`, "arrayBuffer");
  if (!value) throw new HttpError(404, "This result has expired (shopper results are kept for 24 hours).");
  return new Response(value, { headers: { "content-type": metadata?.type ?? "image/jpeg", "cache-control": "public, max-age=86400" } });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path === "/v1/status" && req.method === "GET") return await status(env);
      if (path === "/v1/images" && req.method === "POST") return await upload(env, req);
      if (path === "/v1/tryons" && req.method === "POST") return await startTryon(env, req, url.origin);
      let m = path.match(/^\/v1\/tryons\/([\w-]+)$/);
      if (m && req.method === "GET") return await pollTryon(env, m[1]);
      m = path.match(/^\/v1\/results\/([\w-]+)$/);
      if (m && req.method === "GET") return await result(env, m[1]);
      if (path.startsWith("/v1/")) return json({ error: "Not found" }, 404);
      return env.ASSETS.fetch(req);
    } catch (e: any) {
      if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
      if (e?.name === "TimeoutError") return json({ error: "The try-on took too long. Press Try on again: it picks up the same try-on without a second charge.", code: "TIMEOUT" }, 504);
      return json({ error: "Something went wrong", code: "ERROR" }, 500);
    }
  },
};
