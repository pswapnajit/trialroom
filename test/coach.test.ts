import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore plain JS module shared with the browser
import { L, photoChecks, verdict, lightStats, fitWithin } from "../public/lib/checks.js";
// @ts-ignore
import { srgbToLab, labToRgb, deltaE2000, mainColours, garmentSamples, changeInBox, fitReport, bodyBoxes } from "../public/lib/metrics.js";
import { FRIENDLY } from "../src/index.ts";
import { SAMPLES } from "../src/samples.ts";

// A standing person, normalised MediaPipe landmarks (33 points).
function person({ ankles = true, knees = true, shoulderW = 0.24, wristsIn = false, head = true } = {}) {
  const p = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.05 }));
  const set = (i: number, x: number, y: number, v = 0.95) => (p[i] = { x, y, visibility: v });
  if (head) for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) set(i, 0.5 + ((i % 3) - 1) * 0.03, 0.1 + (i % 2) * 0.02);
  set(L.lShoulder, 0.5 + shoulderW / 2, 0.22); set(L.rShoulder, 0.5 - shoulderW / 2, 0.22);
  set(L.lHip, 0.56, 0.5); set(L.rHip, 0.44, 0.5);
  if (wristsIn) { set(L.lWrist, 0.52, 0.4); set(L.rWrist, 0.48, 0.4); } else { set(L.lWrist, 0.7, 0.52); set(L.rWrist, 0.3, 0.52); }
  if (knees) { set(L.lKnee, 0.55, 0.7); set(L.rKnee, 0.45, 0.7); }
  if (ankles) { set(L.lAnkle, 0.55, 0.92); set(L.rAnkle, 0.45, 0.92); }
  return p;
}
const big = { width: 1024, height: 1536, bytes: 300_000 };
const goodLight = { mean: 140, std: 50 };
const level = (checks: any[], id: string) => checks.find((c) => c.id === id)?.level;

test("a full-length, front-facing photo passes every check", () => {
  const c = photoChecks([person()], big, goodLight);
  assert.equal(verdict(c), "pass", JSON.stringify(c));
});

test("no person, or two people, blocks the try-on", () => {
  assert.equal(verdict(photoChecks([], big, goodLight)), "fail");
  const two = photoChecks([person(), person()], big, goodLight);
  assert.equal(level(two, "person"), "fail");
  assert.equal(verdict(two), "fail");
});

test("length: below the knees and waist-up warn, a missing head fails", () => {
  assert.equal(level(photoChecks([person({ ankles: false })], big, goodLight), "length"), "warn");
  const waist = photoChecks([person({ ankles: false, knees: false })], big, goodLight);
  assert.equal(level(waist, "length"), "warn");
  assert.match(waist.find((c: any) => c.id === "length").title, /Waist-up/);
  assert.equal(level(photoChecks([person({ head: false })], big, goodLight), "length"), "fail");
});

test("turned sideways and hands across the body are warnings, not blocks", () => {
  const side = photoChecks([person({ shoulderW: 0.05 })], big, goodLight);
  assert.equal(level(side, "facing"), "warn");
  const arms = photoChecks([person({ wristsIn: true })], big, goodLight);
  assert.equal(level(arms, "arms"), "warn");
  assert.equal(verdict(arms), "warn");
});

test("size and light", () => {
  assert.equal(level(photoChecks([person()], { width: 400, height: 600, bytes: 1 }, goodLight), "size"), "fail");
  assert.equal(level(photoChecks([person()], { width: 600, height: 900, bytes: 1 }, goodLight), "size"), "warn");
  assert.equal(level(photoChecks([person()], big, { mean: 40, std: 30 }), "light"), "warn");
  assert.equal(level(photoChecks([person()], big, { mean: 230, std: 30 }), "light"), "warn");
  assert.equal(level(photoChecks([person()], big, { mean: 130, std: 10 }), "light"), "warn");
});

test("lightStats and fitWithin", () => {
  const grey = new Uint8ClampedArray(4 * 100).fill(100);
  const s = lightStats(grey, 1);
  assert.ok(Math.abs(s.mean - 100) < 0.01 && s.std < 0.01);
  assert.deepEqual(fitWithin(3000, 4000, 1600), { width: 1200, height: 1600, scaled: true });
  assert.deepEqual(fitWithin(800, 1200, 1600), { width: 800, height: 1200, scaled: false });
});

// Reference pairs from Sharma, Wu & Dalal (2005), the standard CIEDE2000 test data.
test("CIEDE2000 matches the published test data", () => {
  const pairs: [number[], number[], number][] = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, 2.5, 0], [56, -27, -3], 31.903],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
  ];
  for (const [a, b, want] of pairs) assert.ok(Math.abs(deltaE2000(a, b) - want) < 1e-3, `${a} ${b} → ${deltaE2000(a, b)} want ${want}`);
});

test("sRGB ↔ Lab round-trips", () => {
  for (const rgb of [[0, 0, 0], [255, 255, 255], [140, 29, 47], [31, 107, 74], [200, 160, 40]]) {
    assert.deepEqual(labToRgb(srgbToLab(rgb[0], rgb[1], rgb[2])), rgb);
  }
  const white = srgbToLab(255, 255, 255);
  assert.ok(Math.abs(white[0] - 100) < 0.01);
});

function rgba(colours: number[][], each: number) {
  const out: number[] = [];
  for (const c of colours) for (let i = 0; i < each; i++) out.push(c[0], c[1], c[2], 255);
  return new Uint8ClampedArray(out);
}

test("garment colours skip the white backdrop and find the main colour", () => {
  const px = rgba([[255, 255, 255], [40, 60, 130], [250, 250, 248]], 300); // white, indigo, off-white
  const cols = mainColours(garmentSamples(px, 1), 3);
  assert.equal(cols.length, 1);
  assert.deepEqual(cols[0].rgb, [40, 60, 130]);
});

test("fit report: the right colour on the body, face untouched", () => {
  const w = 20, h = 40;
  const before = new Uint8ClampedArray(w * h * 4).fill(180);
  const after = new Uint8ClampedArray(before);
  for (let y = 15; y < 35; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; after[i] = 40; after[i + 1] = 60; after[i + 2] = 130; }
  const torso = changeInBox(before, after, w, { x0: 0, y0: 15, x1: w, y1: 35 }, 14, 1);
  const head = changeInBox(before, after, w, { x0: 0, y0: 0, x1: w, y1: 10 }, 14, 1);
  const product = mainColours(garmentSamples(rgba([[42, 62, 128]], 50), 1), 3);
  const r = fitReport({ garmentColours: product, torso, head, ms: 21_000 });
  assert.equal(r.placed, true);
  assert.equal(r.colour.verdict, "true");
  assert.ok(r.colour.deltaE < 2);
  assert.equal(r.face.verdict, "same");
  assert.equal(r.face.kept, 100);
});

test("fit report: a wrong colour is called off", () => {
  const w = 10, h = 10;
  const before = new Uint8ClampedArray(w * h * 4).fill(180);
  const after = new Uint8ClampedArray(before);
  for (let i = 0; i < after.length; i += 4) { after[i] = 200; after[i + 1] = 30; after[i + 2] = 30; }
  const torso = changeInBox(before, after, w, { x0: 0, y0: 0, x1: w, y1: h }, 14, 1);
  const product = mainColours(garmentSamples(rgba([[40, 60, 130]], 20), 1), 3);
  const r = fitReport({ garmentColours: product, torso, head: { changed: [], changedShare: 0, meanChange: 0 }, ms: 1 });
  assert.equal(r.colour.verdict, "off");
});

test("body boxes: head above torso, inside the picture", () => {
  const { head, torso } = bodyBoxes(person(), 1000, 1500);
  assert.ok(head.y1 <= torso.y0 + 1, JSON.stringify({ head, torso }));
  for (const b of [head, torso]) assert.ok(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= 1000 && b.y1 <= 1500 && b.x1 > b.x0 && b.y1 > b.y0);
});

test("every Clothsy error code the docs list has a plain-language message", () => {
  for (const code of ["PERSON_PHOTO_REJECTED", "GARMENT_REJECTED", "INSUFFICIENT_CREDITS", "RATE_LIMITED", "INVALID_IMAGE_ID", "IMAGE_TOO_LARGE"]) {
    assert.ok(FRIENDLY[code]?.length > 20, code);
  }
});

test("every sample image named in the catalogue exists", async () => {
  const { existsSync } = await import("node:fs");
  for (const s of [...SAMPLES.people, ...SAMPLES.garments]) assert.ok(existsSync(new URL(`../public${s.path}`, import.meta.url)), s.path);
});
