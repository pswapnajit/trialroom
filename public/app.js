import { photoChecks, verdict, lightStats, fitWithin } from "/lib/checks.js";
import { garmentSamples, mainColours, changeInBox, fitReport, bodyBoxes } from "/lib/metrics.js";

const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0";
const POSE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";
const MAX = 4;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const rgbCss = (c) => (c ? `rgb(${c[0]},${c[1]},${c[2]})` : "transparent");
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

const state = {
  status: null,
  photo: null, // { kind: 'sample'|'upload', id?, img, width, height, pose, checks, file?, imageId? }
  picked: new Set(),
  own: [], // garments added by the shopper: { id, title, src, url?, file?, imageId? }
  colours: new Map(),
};

async function api(path, init) {
  const r = await fetch(path, init);
  const body = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw Object.assign(new Error(body.error ?? `HTTP ${r.status}`), { code: body.code });
  return body;
}

// ---------- pose model (lazy) ----------
let posePromise;
function poseModel() {
  posePromise ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import(`${MP}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
    return PoseLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: POSE_MODEL }, runningMode: "IMAGE", numPoses: 3, minPoseDetectionConfidence: 0.5 });
  })();
  return posePromise;
}

const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = () => no(new Error("Couldn't load the image")); i.src = src; });
function pixels(img, w = img.naturalWidth, h = img.naturalHeight) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

// ---------- step 1: photo + coach ----------
async function usePhoto(src, meta) {
  $("photoEmpty").textContent = "Checking the photo…";
  $("checks").innerHTML = `<li class="muted">Loading the pose model and checking the photo…</li>`;
  const img = await loadImg(src);
  const width = img.naturalWidth, height = img.naturalHeight;
  const cv = $("photoCanvas"); cv.width = width; cv.height = height;
  cv.getContext("2d").drawImage(img, 0, 0);
  $("overlay").width = width; $("overlay").height = height;
  $("photoEmpty").hidden = true;
  const model = await poseModel();
  const poses = model.detect(img).landmarks ?? [];
  const checks = photoChecks(poses, { width, height, bytes: meta.bytes ?? 0 }, lightStats(pixels(img)));
  state.photo = { ...meta, img, width, height, pose: poses[0] ?? null, checks, imageId: null };
  drawOverlay();
  renderChecks();
  updateGo();
}

function drawOverlay() {
  const o = $("overlay"), g = o.getContext("2d");
  g.clearRect(0, 0, o.width, o.height);
  const p = state.photo;
  if (!p?.pose || !$("showZones").checked) return;
  const { head, torso } = bodyBoxes(p.pose, p.width, p.height);
  const lw = Math.max(3, p.width / 260);
  const box = (b, colour, label) => {
    g.strokeStyle = colour; g.lineWidth = lw; g.setLineDash([lw * 3, lw * 2]);
    g.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    g.setLineDash([]); g.fillStyle = colour;
    g.font = `700 ${Math.round(p.width / 34)}px -apple-system, sans-serif`;
    const tw = g.measureText(label).width + lw * 4;
    g.fillRect(b.x0, b.y0 - p.width / 26, tw, p.width / 26);
    g.fillStyle = "#fff"; g.fillText(label, b.x0 + lw * 2, b.y0 - p.width / 110);
  };
  box(torso, "#8c1d2f", "garment zone: colour");
  box(head, "#1f6b4a", "face zone: kept?");
  g.fillStyle = "rgba(255,255,255,.9)";
  for (const pt of p.pose) if ((pt.visibility ?? 1) > 0.5) { g.beginPath(); g.arc(pt.x * p.width, pt.y * p.height, lw * 1.2, 0, 7); g.fill(); }
}

function renderChecks() {
  const p = state.photo, v = verdict(p.checks);
  const word = { pass: "Ready", warn: "Ready, with tips", fail: "Fix before trying on" }[v];
  $("coachTitle").innerHTML = `Photo coach <span class="pill ${v}">${word}</span>`;
  const icon = { pass: "✓", warn: "!", fail: "✕" };
  $("checks").innerHTML = p.checks.map((c) => `<li class="${c.level}"><span class="icon">${icon[c.level]}</span><div><b>${esc(c.title)}</b><span>${esc(c.detail)}</span></div></li>`).join("");
  $("consentBox").hidden = p.kind !== "upload";
}

for (const b of document.querySelectorAll(".pick[data-person]")) {
  b.onclick = () => { selectPick(b); const s = sample("people", b.dataset.person); usePhoto(s.path, { kind: "sample", id: s.id, title: s.title }).catch(showPhotoError); };
}
document.querySelector(".pick[data-bad]").onclick = (e) => { selectPick(e.currentTarget); usePhoto("/samples/bad-group.jpg", { kind: "bad", title: "Group photo, dim" }).catch(showPhotoError); };
$("photoFile").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  selectPick(e.target.closest(".pick"));
  usePhoto(URL.createObjectURL(f), { kind: "upload", file: f, bytes: f.size, title: "Your photo" }).catch(showPhotoError);
};
$("consent").onchange = updateGo;
$("showZones").onchange = drawOverlay;
function selectPick(el) { for (const x of document.querySelectorAll(".pick")) x.classList.toggle("on", x === el); }
function showPhotoError(e) { $("checks").innerHTML = `<li class="fail"><span class="icon">✕</span><div><b>Couldn't read that photo</b><span>${esc(e.message)}</span></div></li>`; }
const sample = (kind, id) => state.status?.samples?.[kind]?.find((s) => s.id === id);

// ---------- step 2: rack ----------
function allGarments() {
  const samples = (state.status?.samples?.garments ?? []).map((g) => ({ ...g, src: g.path, sample: true }));
  return [...samples, ...state.own];
}
function renderRack() {
  const person = state.photo?.kind === "sample" ? state.photo.id : null;
  $("rackGrid").innerHTML = allGarments().map((g) => {
    const saved = person && g.sample && state.status?.looks?.[`${person}:${g.id}`];
    return `<button class="garment ${state.picked.has(g.id) ? "on" : ""}" data-g="${esc(g.id)}">
      ${saved ? `<span class="saved">Saved look</span>` : ""}<span class="tick">✓</span>
      <img src="${esc(g.src)}" alt="" loading="lazy"><span class="name">${esc(g.title)}</span><span class="kind">${esc(g.kind ?? "Your garment")}</span></button>`;
  }).join("");
  for (const b of $("rackGrid").querySelectorAll(".garment")) {
    b.onclick = () => {
      const id = b.dataset.g;
      if (state.picked.has(id)) state.picked.delete(id);
      else if (state.picked.size < MAX) state.picked.add(id);
      renderRack(); updateGo();
    };
  }
  $("pickCount").textContent = `${state.picked.size} of ${MAX}`;
}

let ownFile = null;
$("ownFile").onchange = (e) => { ownFile = e.target.files[0] ?? null; if (ownFile) $("ownUrl").value = ownFile.name; };
$("ownAdd").onclick = () => {
  const url = $("ownUrl").value.trim(), title = $("ownTitle").value.trim();
  if (!ownFile && !/^https:\/\//.test(url)) { $("ownUrl").focus(); return; }
  const id = `own-${state.own.length + 1}`;
  state.own.push({ id, title: title || "Your garment", src: ownFile ? URL.createObjectURL(ownFile) : url, url: ownFile ? null : url, file: ownFile });
  ownFile = null; $("ownUrl").value = ""; $("ownTitle").value = "";
  if (state.picked.size < MAX) state.picked.add(id);
  renderRack(); updateGo();
};

function updateGo() {
  const p = state.photo, n = state.picked.size;
  const blocked = !p || verdict(p.checks) === "fail" || (p.kind === "upload" && !$("consent").checked) || n === 0;
  $("tryOn").disabled = blocked;
  $("tryOn").textContent = n ? `Try on ${n} look${n > 1 ? "s" : ""}` : "Try on";
  renderRack();
  if (p && verdict(p.checks) === "fail") $("goNote").textContent = "The photo coach found a problem. Fix it first, so no try-on is wasted.";
  else if (p?.kind === "upload" && !$("consent").checked) $("goNote").textContent = "Tick the consent box under your photo first.";
  else $("goNote").textContent = "Saved looks for Asha and Dev appear instantly. New looks run side by side and usually take 20 to 40 seconds.";
}

// ---------- step 3: looks ----------
async function ensurePersonId() {
  const p = state.photo;
  if (p.kind === "sample") return { sample: p.id };
  if (p.imageId) return { imageId: p.imageId };
  const { width, height } = fitWithin(p.width, p.height, 1600);
  const c = document.createElement("canvas"); c.width = width; c.height = height;
  c.getContext("2d").drawImage(p.img, 0, 0, width, height);
  const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.9));
  const r = await api("/v1/images", { method: "POST", headers: { "content-type": "image/jpeg" }, body: blob });
  p.imageId = r.id;
  return { imageId: r.id };
}

async function garmentRef(g) {
  if (g.sample) return { sample: g.id };
  if (g.imageId) return { imageId: g.imageId };
  if (g.url) return { url: g.url };
  const r = await api("/v1/images", { method: "POST", headers: { "content-type": g.file.type }, body: g.file });
  g.imageId = r.id;
  return { imageId: r.id };
}

async function coloursOf(g) {
  if (!state.colours.has(g.id)) {
    const img = await loadImg(g.src);
    const k = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
    state.colours.set(g.id, mainColours(garmentSamples(pixels(img, w, h), 2), 3));
  }
  return state.colours.get(g.id);
}

$("tryOn").onclick = async () => {
  const picks = allGarments().filter((g) => state.picked.has(g.id));
  $("looks").hidden = false;
  $("lookGrid").innerHTML = "";
  $("looks").scrollIntoView({ behavior: "smooth", block: "start" });
  $("tryOn").disabled = true;
  const t0 = performance.now();
  const cards = picks.map((g) => card(g));
  let person;
  try { person = await ensurePersonId(); }
  catch (e) { cards.forEach((c) => c.fail(e.message)); $("tryOn").disabled = false; return; }
  // Start the looks a moment apart: Clothsy allows 12 starts a minute per account, and staggered starts are turned away less.
  const done = await Promise.all(picks.map((g, i) => new Promise((ok) => setTimeout(ok, i * 1500)).then(() => runLook(g, person, cards[i]))));
  const ok = done.filter(Boolean);
  $("lookTotal").textContent = ok.length ? `${ok.length} look${ok.length > 1 ? "s" : ""} in ${secs(performance.now() - t0)} end to end` : "";
  $("tryOn").disabled = false;
  refreshStatus();
};

function card(g) {
  const el = document.createElement("article");
  el.className = "look";
  el.innerHTML = `<div class="pic"><div class="shimmer"></div><div class="waiting"><div class="timer">0.0 s</div>Dressing…</div><img class="thumb" src="${esc(g.src)}" alt=""></div>
    <div class="body"><p class="title">${esc(g.title)}</p><ul class="report"><li class="muted">Waiting for the try-on…</li></ul></div>`;
  $("lookGrid").append(el);
  const start = performance.now();
  const tick = setInterval(() => { const t = el.querySelector(".timer"); if (t) t.textContent = secs(performance.now() - start); }, 100);
  return {
    el,
    stop: () => clearInterval(tick),
    fail(msg) { clearInterval(tick); el.querySelector(".pic").innerHTML = `<div class="err">${esc(msg)}</div><img class="thumb" src="${esc(g.src)}" alt="">`; el.querySelector(".report").innerHTML = ""; },
  };
}

// One Idempotency-Key per photo and garment: pressing Try on again after an error picks up the same try-on
// instead of starting (and paying for) a second one.
const keys = new Map();
function keyFor(person, g) {
  const k = `${JSON.stringify(person)}|${g.id}`;
  if (!keys.has(k)) keys.set(k, uuid());
  return keys.get(k);
}

async function runLook(g, person, c) {
  try {
    const garment = await garmentRef(g);
    let r = await api("/v1/tryons", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ person, garment, title: g.title, key: keyFor(person, g) }) });
    while (r.status === "pending") {
      await new Promise((ok) => setTimeout(ok, 3000));
      r = await api(`/v1/tryons/${r.id}`);
    }
    if (r.status === "failed") { c.fail(r.message); return null; }
    c.stop();
    const img = await loadImg(r.result);
    const pic = c.el.querySelector(".pic");
    pic.innerHTML = "";
    img.alt = `Try-on: ${g.title}`;
    pic.append(img);
    const thumb = document.createElement("img"); thumb.className = "thumb"; thumb.src = g.src; thumb.alt = ""; pic.append(thumb);
    img.onclick = () => openCompare(g.title, img.src);
    const report = await measure(g, img, r.ms);
    renderReport(c.el, report, r);
    return report;
  } catch (e) {
    c.fail(e.message);
    return null;
  }
}

async function measure(g, img, ms) {
  const p = state.photo;
  if (!p.pose) return { ms, colour: { verdict: "unknown" }, face: null, placed: null };
  const before = pixels(p.img, p.width, p.height);
  const after = pixels(img, p.width, p.height); // the result is drawn at the photo's size
  const { head, torso } = bodyBoxes(p.pose, p.width, p.height);
  return fitReport({ garmentColours: await coloursOf(g), torso: changeInBox(before, after, p.width, torso), head: changeInBox(before, after, p.width, head, 14, 2), ms });
}

function renderReport(el, rep, r) {
  const colourTag = { true: ["good", "true to the product"], close: ["warn", "close"], off: ["bad", "off"], unknown: ["", "not measured"] }[rep.colour.verdict];
  const faceTag = rep.face ? { same: ["good", "unchanged"], slight: ["warn", "slightly changed"], changed: ["bad", "changed"] }[rep.face.verdict] : null;
  el.querySelector(".report").innerHTML = `
    <li><span class="k">Time</span><span class="v"><b>${secs(rep.ms)}</b> ${r.saved ? `<span class="tag">saved look</span>` : `<span class="tag good">live</span>`}</span></li>
    <li><span class="k">Colour</span><span class="v"><span class="sw" style="background:${rgbCss(rep.colour.product)}" title="Product"></span> → <span class="sw" style="background:${rgbCss(rep.colour.result)}" title="On you"></span> <span class="tag ${colourTag[0]}">${colourTag[1]}</span>${rep.colour.deltaE != null ? ` <span class="muted">ΔE ${rep.colour.deltaE.toFixed(1)}</span>` : ""}</span></li>
    ${faceTag ? `<li><span class="k">Face</span><span class="v"><span class="tag ${faceTag[0]}">${faceTag[1]}</span> <span class="muted">${rep.face.kept.toFixed(0)}% kept</span></span></li>` : ""}
    ${rep.placed != null ? `<li><span class="k">Placed</span><span class="v">${rep.placed ? `<span class="tag good">on the body</span>` : `<span class="tag bad">little changed</span>`} <span class="muted">${Math.round(rep.torsoChanged * 100)}% of the garment zone</span></span></li>` : ""}
    ${r.saved ? `<li class="muted">First made live on ${new Date(r.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}.</li>` : ""}`;
}

// ---------- compare ----------
function openCompare(title, after) {
  $("cmpTitle").textContent = title;
  $("cmpBefore").src = $("photoCanvas").toDataURL("image/jpeg", 0.9);
  $("cmpAfter").src = after;
  $("cmpRange").value = 50; setCut(50);
  $("compare").showModal();
}
const setCut = (v) => { $("cmpAfterWrap").style.clipPath = `inset(0 0 0 ${v}%)`; };
$("cmpRange").oninput = (e) => setCut(e.target.value);
$("cmpClose").onclick = () => $("compare").close();

// ---------- status ----------
async function refreshStatus() {
  try {
    state.status = await api("/v1/status");
    const s = state.status;
    const left = Math.max(0, s.cap - s.today);
    $("credits").textContent = `${left} of ${s.cap} live try-ons left today${s.credits != null ? ` · ${s.credits} Clothsy credits in the account` : ""} · saved looks are free`;
    renderRack();
  } catch { $("credits").textContent = ""; }
}

await refreshStatus();
// Start with Asha and her saved looks picked, so the first click shows results straight away.
for (const g of state.status?.samples?.garments ?? []) {
  if (state.picked.size < MAX && state.status.looks?.[`person-asha:${g.id}`]) state.picked.add(g.id);
}
document.querySelector('.pick[data-person="person-asha"]').click();
poseModel().catch(() => {});
