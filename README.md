# Trial Room

**Four outfits on one photo, in about half a minute, with a fit report for each.**

Live: https://trialroom.alibi-line.workers.dev · Built for HackTheFashion Global'26 on the [Clothsy AI try-on API](https://clothsyai.fabricvton.com/docs/api).

Virtual try-on fails in two boring ways: the shopper's photo was never going to work, or the result quietly isn't the product (wrong colour, a different face). Trial Room checks the first before any credit is spent, and measures the second after every look.

## What it does

1. **Photo coach, before the try-on.** A pose model (MediaPipe Pose Landmarker) runs in the browser and checks the photo: exactly one person, head and feet in frame, facing the camera, hands clear of the torso, at least 512 px, sensible light. Fails block the Try on button, so a group photo or a cropped head never costs a credit. Warnings (waist-up, sideways, dim) let it run and say what to fix.
2. **Up to four garments at once.** The photo is shrunk to 1,600 px and uploaded to Clothsy **once** (`POST /images`), and every garment reuses that image id. The looks run in parallel through `POST /tryons/sync`, each with its own live timer.
3. **A fit report for every look, measured in the browser:**
   - **Time**: start to finished image, as the shopper waited for it.
   - **Colour**: the product's main colour (k-means in CIELAB, white backdrop removed) against the colour that actually appeared on the body, as a CIEDE2000 difference. Under 10 reads as true to the product, under 18 as close.
   - **Face kept**: how much the face box changed between the photo and the result.
   - **Placed**: whether the garment zone changed at all.

   The boxes drawn on the photo show exactly where each is measured.
4. **Before and after slider** on every result.

## How it uses the Clothsy API

| Call | Where | Why |
|---|---|---|
| `POST /images` | `src/index.ts` `upload()` | One upload of the shopper photo; the `img_` id is reused for every garment. Shopper garments uploaded the same way. |
| `POST /tryons/sync` | `startTryon()` | Waits for the finished image, so the browser never polls. Every call carries an `Idempotency-Key`, so pressing Try on again after a timeout does not charge twice. |
| `GET /tryons/{id}` | `pollTryon()` | Only when the sync wait returns 202. |
| `GET /account` | `status()` | Credits left, cached for 60 s. |

The key lives only in the Worker (`CLOTHSY_API_KEY` secret). Result images are copied to Workers KV so the page can measure them from its own origin: shopper results expire after 24 hours like Clothsy's own links; results for the two sample people are kept, so judges and visitors see them instantly without spending credits. Clothsy's error codes are mapped to plain sentences (`FRIENDLY` in `src/index.ts`).

The demo runs on free credits, so live try-ons are capped (8 a day, 4 per visitor). Saved looks for the sample people are always free.

## Run it

```bash
npm install
echo "CLOTHSY_API_KEY=sk_..." > .dev.vars
npx wrangler kv namespace create trialroom-data   # put the id in wrangler.toml
npm test
npx wrangler dev
```

Deploy: `npx wrangler secret put CLOTHSY_API_KEY` then `npx wrangler deploy`.

## Tests

`npm test`: 14 tests for the photo coach (every pass, warn and fail path), the CIEDE2000 implementation against the published Sharma test pairs, sRGB↔Lab round-trips, backdrop removal, the fit report on synthetic before/after images, and the error-message map.

## Files

- `public/lib/checks.js`: the photo coach (pure functions over pose landmarks)
- `public/lib/metrics.js`: Lab conversion, CIEDE2000, k-means main colours, change measurement, the fit report
- `public/app.js`: the page
- `src/index.ts`: the Worker in front of Clothsy
- `src/samples.ts`: the demo catalogue

All sample people and garments were generated for this project. Asha and Dev are fictional; the garments are unbranded.

## Licence

MIT
