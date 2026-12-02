/* Panel Kolam Nila — terhubung ke REST API + SSE backend (same origin, login via cookie). */
const DEV = "01";
const D = `/devices/${DEV}`;

/* ===================== STATE ===================== */
const P = {
  ph:   { name: "pH",               unit: "",     c: "var(--ph)",   min: 6,  max: 9,  dec: 2, act: "Pompa buang + isi" },
  suhu: { name: "Suhu air",         unit: "°C",   c: "var(--temp)", min: 20, max: 35, dec: 1, act: "Heater, pompa" },
  do:   { name: "Oksigen terlarut", unit: "mg/L", c: "var(--do)",   min: 2,  max: 10, dec: 2, act: "Aerator" },
};
const KEYS = Object.keys(P);
const MAXPTS = 900; // 30 menit @ 2 detik
for (const k of KEYS) Object.assign(P[k], { v: null, st: null, sp: null, lo: null, hi: null, wlo: null, whi: null, kp0: null, ki0: null, kd0: null, ts: [], hist: [], err: [], derr: [], gk: [], gi: [], gd: [] });

const A = [
  { k: "aerator",     name: "Aerator",     sub: "PWM via MOSFET", icon: "aer",  val: 0 },
  { k: "heater",      name: "Heater",      sub: "Relay 1",        icon: "heat", val: 0 },
  { k: "pompa_buang", name: "Pompa buang", sub: "Relay 2",        icon: "out",  val: 0 },
  { k: "pompa_isi",   name: "Pompa isi",   sub: "Relay 3",        icon: "in",   val: 0 },
];
const state = { mode: null, metode: null, online: false, lastSeen: null, seq: null, delays: [], status: null };
const MODE = { auto: "Otomatis", manual: "Manual" };
const METODE = { "fuzzy-pid": "Fuzzy-PID", pid: "PID" };
const ST = { aman: "ok", waspada: "warn", bahaya: "bad" };
const stLabel = { ok: "Aman", warn: "Waspada", bad: "Bahaya", idle: "Tidak ada data" };

/* ===================== UTIL ===================== */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n, d = 1) => (n == null || isNaN(n) ? "—" : Number(n).toLocaleString("id-ID", { minimumFractionDigits: d, maximumFractionDigits: d }));
const num = (s) => Number(String(s).trim().replace(",", "."));
const hhmm = (d) => new Date(d).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
const hhmmss = (d) => new Date(d).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).replace(/\./g, ":");
const fmtDate = (d) => new Date(d).toLocaleDateString("id-ID", { day: "2-digit", month: "short" }) + " " + hhmm(d);
const dur = (s) => { if (s == null) return "—"; const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d} hari ${h} jam` : h ? `${h} jam ${m} mnt` : `${m} mnt`; };
const cssVar = (v) => getComputedStyle(document.documentElement).getPropertyValue(v.replace(/var\(|\)/g, "")).trim();
const levelOf = (p, v) => (v == null || p.lo == null ? "idle" : v >= p.lo && v <= p.hi ? "ok" : v >= p.wlo && v <= p.whi ? "warn" : "bad");
const stOf = (p) => (p.st ? ST[p.st] : "idle");
let tt;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("show"), 3200); }

async function api(path, { method = "GET", body } = {}) {
  const r = await fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let j = null;
  try { j = await r.json(); } catch {}
  if (r.status === 401 && path !== "/auth/login") { showLogin(); throw new Error("Sesi habis, silakan masuk lagi"); }
  if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
  return j;
}
const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

/* ===================== CHART (SVG ringan) ===================== */
function placeholder(svg, text) {
  const W = svg.clientWidth || 600, H = svg.clientHeight || 240;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = `<rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="10" fill="#F6F9F8" stroke="#D5DFDB" stroke-dasharray="4 4"/><text x="${W / 2}" y="${H / 2}" text-anchor="middle" style="font-size:14px">${esc(text)}</text>`;
}
function lineChart(svg, series, opt = {}) {
  series = series.filter((s) => s.data.length);
  const all = series.flatMap((s) => s.data).filter((v) => v != null);
  const n = Math.max(0, ...series.map((s) => s.data.length));
  if (n < 2 || !all.length) return placeholder(svg, opt.empty || "Belum ada data.");
  const W = svg.clientWidth || 600, H = svg.clientHeight || 240;
  const pad = { l: 40, r: 10, t: 10, b: 22 };
  let mn = opt.min ?? Math.min(...all), mx = opt.max ?? Math.max(...all);
  if (opt.band) { mn = Math.min(mn, opt.band[0]); mx = Math.max(mx, opt.band[1]); }
  if (mn === mx) { mn -= 1; mx += 1; }
  const span = mx - mn; mn -= span * 0.08; mx += span * 0.08;
  const x = (i) => pad.l + (i * (W - pad.l - pad.r)) / (n - 1);
  const y = (v) => pad.t + (1 - (v - mn) / (mx - mn)) * (H - pad.t - pad.b);
  let g = "";
  for (let i = 0; i <= 4; i++) {
    const v = mn + ((mx - mn) * i) / 4, yy = y(v);
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" stroke="#E4ECE9"/>`;
    g += `<text x="${pad.l - 6}" y="${yy + 4}" text-anchor="end">${fmt(v, opt.dec ?? 1)}</text>`;
  }
  if (opt.band) { const [a, b] = opt.band; g += `<rect x="${pad.l}" width="${W - pad.l - pad.r}" y="${y(b)}" height="${y(a) - y(b)}" fill="#2E9466" opacity=".07"/>`; }
  (opt.xlabels || []).forEach(([i, t]) => { g += `<text x="${x(i)}" y="${H - 5}" text-anchor="middle">${esc(t)}</text>`; });
  series.forEach((s) => {
    const pts = s.data.map((v, i) => (v == null ? null : [x(i), y(v)]));
    const d = pts.map((p, i) => (p ? `${i && pts[i - 1] ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}` : "")).join(" ");
    if (s.fill) g += `<path d="${d} L${x(s.data.length - 1)} ${H - pad.b} L${x(0)} ${H - pad.b}Z" fill="${s.color}" opacity=".08"/>`;
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.w || 2}" ${s.dash ? 'stroke-dasharray="5 4"' : ""} stroke-linejoin="round" stroke-linecap="round"/>`;
  });
  const s0 = series[0], last = s0.data.length - 1;
  if (opt.dot && s0.data[last] != null) g += `<circle cx="${x(last)}" cy="${y(s0.data[last])}" r="4" fill="${s0.color}" stroke="#fff" stroke-width="2"/>`;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = g;
}
const tsLabels = (ts) => { const n = ts.length, out = []; if (n < 2) return out; for (let j = 0; j <= 5; j++) { const i = Math.round((j * (n - 1)) / 5); out.push([i, hhmm(ts[i])]); } return out; };

/* ===================== DATA MASUK ===================== */
function pushKontrol(l, ts) {
  const p = P[l.param]; if (!p) return;
  p.ts.push(ts); p.hist.push(l.pv); p.err.push(l.e); p.derr.push(l.de); p.gk.push(l.kp); p.gi.push(l.ki); p.gd.push(l.kd);
  if (p.ts.length > MAXPTS) for (const a of ["ts", "hist", "err", "derr", "gk", "gi", "gd"]) p[a].splice(0, p[a].length - MAXPTS);
  p.sp = l.sp;
}
function applySensor(s) {
  for (const k of KEYS) P[k].v = s[k];
  if (s.paramStatus) for (const k of KEYS) P[k].st = s.paramStatus[k];
  state.seq = s.seq;
  if (s.delayMs != null) { state.delays.push(s.delayMs); if (state.delays.length > 30) state.delays.shift(); }
}
function applyAktuator(a) { for (const x of A) x.val = a[x.k] ?? 0; }
function applyStatus(s) {
  if (s.online) state.status = s;
  state.online = !!s.online;
  if (s.lastSeenAt) state.lastSeen = new Date(s.lastSeenAt).getTime();
}
function setModeMetode(mode, metode) {
  const modeChanged = mode && mode !== state.mode;
  if (mode) state.mode = mode;
  if (metode) state.metode = metode;
  $("chipMode").textContent = MODE[state.mode] ?? "—";
  $("chipMetode").textContent = METODE[state.metode] ?? "—";
  for (const [id, v] of [["modeSeg", state.mode], ["metodeSeg", state.metode]])
    $(id).querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === v)));
  if (modeChanged) renderOverrides();
}

/* ===================== RINGKASAN ===================== */
function renderCards() {
  $("paramCards").innerHTML = KEYS.map((k) => {
    const p = P[k], st = stOf(p), pct = (v) => Math.max(0, Math.min(100, ((v - p.min) / (p.max - p.min)) * 100)).toFixed(2);
    const bands = p.lo == null ? "" : `<div class="warnband" style="left:${pct(p.wlo)}%;width:${pct(p.whi) - pct(p.wlo)}%"></div><div class="okband" style="left:${pct(p.lo)}%;width:${pct(p.hi) - pct(p.lo)}%"></div>`;
    return `<article class="param" style="--c:${p.c}">
      <div class="param-top"><span class="param-name">${p.name}</span><span class="badge ${st}">${stLabel[st]}</span></div>
      <div class="reading num">${p.v == null ? "—" : fmt(p.v, p.dec)}<small>${p.unit}</small></div>
      <div class="param-info">Setpoint ${p.sp == null ? "—" : fmt(p.sp, p.dec === 2 ? 1 : 0)}${p.unit ? " " + p.unit : ""} · ideal ${fmt(p.lo, 1)}–${fmt(p.hi, 1)} · ${p.act}</div>
      <div class="ruler" aria-hidden="true"><div class="track"></div>${bands}
        ${p.sp == null ? "" : `<div class="sp" style="left:${pct(p.sp)}%"></div>`}
        ${p.v == null ? "" : `<div class="mark" style="left:${pct(p.v)}%"></div>`}</div>
      <div class="ruler-scale"><span>${p.min}</span><span>${p.max}</span></div>
      <svg class="spark" id="spark-${k}" aria-hidden="true"></svg>
    </article>`;
  }).join("");
  for (const k of KEYS) {
    const svg = $("spark-" + k), p = P[k], d = p.hist.slice(-40).filter((v) => v != null);
    if (d.length < 2) continue;
    const W = svg.clientWidth || 300, H = 38, mn = Math.min(...d), mx = Math.max(...d);
    const path = d.map((v, i) => `${i ? "L" : "M"}${((i * W) / (d.length - 1)).toFixed(1)} ${(4 + (1 - (v - mn) / (mx - mn || 1)) * (H - 8)).toFixed(1)}`).join(" ");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `<path d="${path}" fill="none" stroke="${cssVar(p.c)}" stroke-width="1.8" stroke-linejoin="round"/>`;
  }
}

let trendKey = "ph";
function renderTrend() {
  const p = P[trendKey];
  lineChart($("trendChart"), [
    { data: p.hist, color: cssVar(p.c), fill: true, w: 2.2 },
    { data: p.hist.map(() => p.sp), color: "#16332E", dash: true, w: 1.3 },
  ], { band: p.lo == null ? null : [p.lo, p.hi], dec: p.dec, dot: true, xlabels: tsLabels(p.ts), empty: "Belum ada data kontrol dari ESP32." });
  $("trendLegend").innerHTML = `<span style="--c:${p.c}">${p.name}</span><span class="dash" style="--c:var(--ink)">Setpoint ${fmt(p.sp, 1)} ${p.unit}</span><span style="--c:#9CD3B9">Rentang ideal</span>`;
}

const ICONS = {
  aer: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="16" r="3"/><circle cx="15" cy="9" r="2"/><circle cx="17" cy="17" r="1.5"/><circle cx="9" cy="6" r="1.2"/></svg>',
  heat: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/></svg>',
  out: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12M7 10l5 5 5-5M4 20h16"/></svg>',
  in: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 15V3M7 8l5-5 5 5M4 20h16"/></svg>',
};
function renderActs() {
  $("actList").innerHTML = A.map((a) => {
    const on = a.val > 0;
    return `<div class="act"><div class="act-ic ${on ? "" : "off"}">${ICONS[a.icon]}</div>
      <div><div class="act-name">${a.name}</div><div class="act-sub">${a.sub}</div>
        ${a.k === "aerator" ? `<div class="bar"><i style="width:${a.val}%"></i></div>` : ""}</div>
      <div class="state ${on ? "on" : "offs"} num">${a.k === "aerator" && on ? a.val + "%" : on ? "Menyala" : "Mati"}</div></div>`;
  }).join("");
  $("heroAct").textContent = `${A.filter((a) => a.val > 0).length} dari 4`;
  syncOverrides();
}

function renderHero() {
  const hero = $("hero"), t = $("heroTitle"), x = $("heroText");
  if (!state.online) {
    hero.className = "hero bad";
    t.textContent = "ESP32 tidak terhubung.";
    x.textContent = state.lastSeen ? `Data terakhir diterima ${fmtDate(state.lastSeen)}. Periksa daya dan WiFi perangkat.` : "Belum ada data dari perangkat sejak server berjalan.";
    return;
  }
  const sts = KEYS.map((k) => [P[k], stOf(P[k])]);
  const worst = sts.some((s) => s[1] === "bad") ? "bad" : sts.some((s) => s[1] === "warn") ? "warn" : "ok";
  hero.className = "hero" + (worst === "ok" ? "" : " " + worst);
  const off = sts.filter((s) => s[1] === worst).map((s) => (s[0].name === "pH" ? "pH" : s[0].name.toLowerCase()));
  if (worst === "ok") { t.textContent = "Air kolam aman untuk ikan nila."; x.textContent = "pH, suhu, dan oksigen terlarut berada di rentang ideal."; }
  else if (worst === "warn") { t.textContent = "Perlu diperhatikan: " + off.join(" dan ") + "."; x.textContent = "Nilai mendekati batas ideal. Sistem sedang mengoreksi lewat aktuator."; }
  else { t.textContent = "Bahaya: " + off.join(" dan ") + " di luar batas."; x.textContent = "Periksa kolam sekarang."; }
  $("heroUp").textContent = dur(state.status?.uptime_s);
}

function renderDevice() {
  const on = state.online, s = state.status || {};
  for (const id of ["devDot", "sideDot"]) $(id).classList.toggle("off", !on);
  $("devStatus").textContent = on ? "Online" : "Offline";
  $("sideStatus").textContent = on ? "ESP32 online" : "ESP32 offline";
  $("espSt").textContent = on ? "Online" : "Offline";
  const rssi = s.rssi != null ? s.rssi + " dBm" : "—";
  $("devRssi").textContent = rssi; $("devRssi2").textContent = rssi;
  $("devFw").textContent = s.fw ?? "—"; $("espFw").textContent = s.fw ?? "—";
  $("espIp").textContent = s.ip ?? "—";
  $("espHeap").textContent = s.heap != null ? Math.round(s.heap / 1024) + " KB" : "—";
  $("espUp").textContent = dur(s.uptime_s);
  $("devSeq").textContent = state.seq != null ? state.seq.toLocaleString("id-ID") : "—";
  $("devDelay").textContent = state.delays.length ? Math.round(state.delays.reduce((a, b) => a + b, 0) / state.delays.length) + " ms" : "—";
}

let events = [];
function renderEvents() {
  $("eventList").innerHTML = events.length
    ? events.slice(0, 5).map((e) => `<li><time>${hhmm(e.at)}</time><span>${esc(e.detail)}</span></li>`).join("")
    : `<li><time></time><span>Belum ada kejadian.</span></li>`;
}

/* ===================== KONTROL ===================== */
function renderOverrides() {
  const manual = state.mode === "manual";
  const aer = A[0];
  $("overrides").innerHTML = A.map((a) => {
    if (a.k === "aerator") return `<div class="override"><div><div class="act-name">Aerator</div><div class="act-sub">Kecepatan <b class="num" id="aerVal">${aer.val}%</b></div>
      <input type="range" min="0" max="100" value="${aer.val}" id="aerRange" ${manual ? "" : "disabled"} aria-label="Kecepatan aerator" style="margin-top:6px"></div>
      <label class="switch"><input type="checkbox" data-a="${a.k}" ${a.val > 0 ? "checked" : ""} ${manual ? "" : "disabled"} aria-label="Aerator"><span></span></label></div>`;
    return `<div class="override"><div><div class="act-name">${a.name}</div><div class="act-sub">${a.sub}</div></div>
      <label class="switch"><input type="checkbox" data-a="${a.k}" ${a.val > 0 ? "checked" : ""} ${manual ? "" : "disabled"} aria-label="${a.name}"><span></span></label></div>`;
  }).join("");
  $("manualWarn").hidden = !manual;
  $("manualHint").textContent = manual ? "Perubahan langsung dikirim ke ESP32." : "Aktif hanya di mode manual.";
  document.querySelectorAll("#overrides input[type=checkbox]").forEach((el) => el.addEventListener("change", (e) => {
    const a = A.find((x) => x.k === e.target.dataset.a), on = e.target.checked;
    const other = A.find((x) => x.k === (a.k === "pompa_isi" ? "pompa_buang" : "pompa_isi"));
    if ((a.k === "pompa_isi" || a.k === "pompa_buang") && on && other.val > 0) { e.target.checked = false; toast(`${a.name} ditolak: ${other.name.toLowerCase()} masih menyala.`); return; }
    const value = a.k === "aerator" ? (on ? Number($("aerRange").value) || 50 : 0) : on ? 1 : 0;
    sendCmd("override", { aktuator: a.k, value });
  }));
  const r = $("aerRange");
  r.addEventListener("input", (e) => { $("aerVal").textContent = e.target.value + "%"; });
  r.addEventListener("change", (e) => sendCmd("override", { aktuator: "aerator", value: Number(e.target.value) }));
}
function syncOverrides() {
  document.querySelectorAll("#overrides input[type=checkbox]").forEach((el) => { el.checked = A.find((x) => x.k === el.dataset.a).val > 0; });
  const r = $("aerRange");
  if (r && document.activeElement !== r) { r.value = A[0].val; $("aerVal").textContent = A[0].val + "%"; }
}

function renderTuning() {
  const inp = (k, f, v, d, w = 80) => `<input class="input num" style="width:${w}px" id="tu-${k}-${f}" value="${v == null ? "" : fmt(v, d)}" inputmode="decimal" aria-label="${f} ${P[k].name}">`;
  $("tuningBody").innerHTML = KEYS.map((k) => {
    const p = P[k], i = p.gk.length - 1;
    return `<tr><td><b>${p.name}</b></td>
      <td>${inp(k, "sp", p.sp, p.dec === 2 ? 2 : 1)}</td><td>${inp(k, "lo", p.lo, 1)}</td><td>${inp(k, "hi", p.hi, 1)}</td>
      <td>${inp(k, "kp", p.kp0 ?? p.gk[i], 2, 70)}</td><td>${inp(k, "ki", p.ki0 ?? p.gi[i], 3, 70)}</td><td>${inp(k, "kd", p.kd0 ?? p.gd[i], 2, 70)}</td>
      <td>${p.act}</td></tr>`;
  }).join("");
  document.querySelectorAll("#tuningBody input").forEach((el) => { el.dataset.orig = el.value; });
}
$("saveTuning").addEventListener("click", safe(async () => {
  const changed = (k, f) => { const el = $(`tu-${k}-${f}`); return el.value !== el.dataset.orig; };
  const val = (k, f) => { const v = num($(`tu-${k}-${f}`).value); if (!isFinite(v)) throw new Error(`Nilai ${f} ${P[k].name} tidak valid`); return v; };
  let n = 0;
  for (const k of KEYS) {
    const p = P[k];
    if (changed(k, "sp")) { await sendCmd("set_setpoint", { param: k, sp: val(k, "sp") }); n++; }
    if (["kp", "ki", "kd"].some((f) => changed(k, f))) { await sendCmd("set_gain", { param: k, kp: val(k, "kp"), ki: val(k, "ki"), kd: val(k, "kd") }); n++; }
    if (changed(k, "lo") || changed(k, "hi")) {
      await api(`/thresholds/${k}`, { method: "PUT", body: { safeMin: val(k, "lo"), safeMax: val(k, "hi"), warnMin: p.wlo, warnMax: p.whi } });
      n++;
    }
  }
  if (!n) return toast("Tidak ada nilai yang berubah.");
  await loadThresholds();
  await loadSettings();
  renderTuning();
  toast(`${n} perubahan dikirim.`);
}));

let cmds = [];
const CMD_LABEL = { set_mode: "mode", set_metode: "metode", set_setpoint: "setpoint", set_gain: "gain awal", override: "override", test_aktuator: "tes aktuator", reboot: "reboot" };
function cmdDesc(c) {
  const d = c.data || {}, a = A.find((x) => x.k === d.aktuator);
  switch (c.type) {
    case "set_mode": return MODE[d.mode];
    case "set_metode": return METODE[d.metode];
    case "set_setpoint": return `${P[d.param]?.name} ${d.sp} ${P[d.param]?.unit}`;
    case "set_gain": return `${P[d.param]?.name} Kp ${d.kp} · Ki ${d.ki} · Kd ${d.kd}`;
    case "override": return a?.k === "aerator" ? `Aerator PWM ${d.value}%` : `${a?.name} ${d.value ? "ON" : "OFF"}`;
    case "test_aktuator": return `${a?.name} ${d.duration_s} detik`;
    default: return "Mulai ulang ESP32";
  }
}
function cmdBadge(c) {
  if (c.status === "ok") return '<span class="badge ok">Dikonfirmasi</span>';
  if (c.status === "pending") return '<span class="badge idle">Menunggu balasan</span>';
  if (c.status === "rejected") return `<span class="badge bad" title="${esc(c.msg)}">Ditolak: ${esc(c.msg)}</span>`;
  return '<span class="badge bad">Tidak dibalas</span>';
}
function renderCmds() {
  $("cmdBody").innerHTML = cmds.length
    ? cmds.slice(0, 10).map((c) => `<tr><td class="num">${hhmmss(c.createdAt)}</td><td>${CMD_LABEL[c.type] ?? esc(c.type)}</td><td>${esc(cmdDesc(c))}</td><td>${cmdBadge(c)}</td><td class="r num">${c.latencyMs != null ? c.latencyMs + " ms" : "—"}</td></tr>`).join("")
    : `<tr><td colspan="5">Belum ada perintah.</td></tr>`;
}
async function sendCmd(type, data) {
  try {
    const { data: c } = await api(`${D}/commands`, { method: "POST", body: { type, data } });
    if (!cmds.some((x) => x.id === c.id)) cmds.unshift(c);
    renderCmds();
    return c;
  } catch (e) { toast(e.message); }
}
function onAck(c) {
  if (!c?.type) return;
  const i = cmds.findIndex((x) => x.id === c.id);
  if (i >= 0) cmds[i] = c; else cmds.unshift(c);
  renderCmds();
  const what = `${CMD_LABEL[c.type] ?? c.type} ${cmdDesc(c)}`;
  if (c.status === "ok") toast(`${what}: dikonfirmasi ESP32 (${c.latencyMs} ms)`);
  else if (c.status === "rejected") toast(`${what}: ditolak — ${c.msg}`);
  else if (c.status === "timeout") toast(`${what}: tidak dibalas ESP32`);
  if (c.status === "ok" && (c.type === "set_setpoint" || c.type === "set_gain")) loadSettings().then(renderTuning).catch(() => {});
}

function bindSeg(id, cb) {
  const seg = $(id);
  seg.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", "false"));
    b.setAttribute("aria-pressed", "true");
    cb(b);
  }));
}

/* ===================== FUZZY-PID ===================== */
const LV = ["NB", "NM", "NS", "ZE", "PS", "PM", "PB"];
const RB = {
  kp: [["PB","PB","PM","PM","PS","ZE","ZE"],["PB","PB","PM","PS","PS","ZE","NS"],["PM","PM","PM","PS","ZE","NS","NS"],["PM","PM","PS","ZE","NS","NM","NM"],["PS","PS","ZE","NS","NS","NM","NM"],["PS","ZE","NS","NM","NM","NM","NB"],["ZE","ZE","NM","NM","NM","NB","NB"]],
  ki: [["NB","NB","NM","NM","NS","ZE","ZE"],["NB","NB","NM","NS","NS","ZE","ZE"],["NB","NM","NS","NS","ZE","PS","PS"],["NM","NM","NS","ZE","PS","PM","PM"],["NM","NS","ZE","PS","PS","PM","PB"],["ZE","ZE","PS","PS","PM","PB","PB"],["ZE","ZE","PS","PM","PM","PB","PB"]],
  kd: [["PS","NS","NB","NB","NB","NM","PS"],["PS","NS","NB","NM","NM","NS","ZE"],["ZE","NS","NM","NM","NS","NS","ZE"],["ZE","NS","NS","NS","NS","NS","ZE"],["ZE","ZE","ZE","ZE","ZE","ZE","ZE"],["PB","NS","PS","PS","PS","PS","PB"],["PB","PM","PM","PM","PS","PS","PB"]],
};
const lvColor = { NB: "#C9DDF0", NM: "#DCE8F4", NS: "#EBF2F8", ZE: "#F1F4F3", PS: "#FBEEE3", PM: "#F7DDC8", PB: "#F2C7A6" };
let fzKey = "ph", ruleKey = "kp";
// Keanggotaan segitiga 7 level pada semesta [-1, 1] (pusat tiap 1/3)
const memberships = (n) => LV.map((_, i) => Math.max(0, 1 - Math.abs(Math.max(-1, Math.min(1, n)) - (-1 + i / 3)) * 3));
function renderFuzzy() {
  const p = P[fzKey], i = p.hist.length - 1;
  if (i < 0) {
    $("fzMetrics").innerHTML = "";
    placeholder($("errChart"), "Belum ada data kontrol."); placeholder($("gainChart"), "Belum ada data kontrol.");
    $("rules").innerHTML = ""; $("activeRules").innerHTML = ""; return;
  }
  const scale = p.lo == null ? 1 : (p.hi - p.lo) / 2;
  const me = memberships(p.err[i] / scale), md = memberships((p.derr[i] * 6) / scale);
  const ei = me.indexOf(Math.max(...me)), di = md.indexOf(Math.max(...md));
  const m = [["Nilai sensor", fmt(p.hist[i], p.dec), p.unit], ["Error (e)", fmt(p.err[i], 2), ""], ["Kp aktif", fmt(p.gk[i], 2), p.kp0 != null ? `awal ${fmt(p.kp0, 2)}` : ""], ["Ki / Kd aktif", `${fmt(p.gi[i], 3)} / ${fmt(p.gd[i], 2)}`, ""]];
  $("fzMetrics").innerHTML = m.map((x) => `<div class="metric"><span>${x[0]}</span><b class="num">${x[1]}<small>${x[2]}</small></b></div>`).join("");
  const xl = tsLabels(p.ts);
  lineChart($("errChart"), [{ data: p.err, color: cssVar("--teal") }, { data: p.derr, color: cssVar("--warn"), w: 1.5 }], { dec: 2, xlabels: xl });
  const series = [{ data: p.gk, color: cssVar("--ph") }, { data: p.gi.map((v) => v * 10), color: cssVar("--water") }, { data: p.gd, color: cssVar("--temp") }];
  if (p.kp0 != null) series.push({ data: p.gk.map(() => p.kp0), color: cssVar("--ph"), dash: true, w: 1 });
  lineChart($("gainChart"), series, { dec: 2, xlabels: xl });
  let h = `<div class="h"></div>` + LV.map((l) => `<div class="h">${l}</div>`).join("");
  RB[ruleKey].forEach((row, r) => { h += `<div class="h">${LV[r]}</div>` + row.map((v, c) => `<div class="${r === ei && c === di ? "hit" : ""}" style="background:${lvColor[v]}">${v}</div>`).join(""); });
  $("rules").innerHTML = h;
  const act = [];
  me.forEach((a, r) => md.forEach((b, c) => { const w = Math.min(a, b); if (w > 0) act.push([r, c, w]); }));
  act.sort((a, b) => b[2] - a[2]);
  $("activeRules").innerHTML = act.slice(0, 4).map(([r, c, w]) => `<tr><td>Jika e ${LV[r]} dan Δe ${LV[c]}, maka ΔKp ${RB.kp[r][c]}, ΔKi ${RB.ki[r][c]}, ΔKd ${RB.kd[r][c]}</td><td class="r num">${fmt(w, 2)}</td></tr>`).join("");
}

/* ===================== RIWAYAT ===================== */
const INTERVALS = ["raw", "1m", "5m", "1h"];
const TYPES = ["sensor", "aktuator", "kontrol"];
const toLocalInput = (d) => new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
function histQuery() {
  const from = new Date($("fFrom").value), to = new Date($("fTo").value);
  if (isNaN(from) || isNaN(to)) throw new Error("Rentang waktu tidak valid");
  return `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
}
const onOff = (v) => (v ? "Menyala" : "Mati");
async function loadHist() {
  const type = TYPES[$("fType").selectedIndex], interval = INTERVALS[$("fInt").selectedIndex];
  const q = histQuery() + (type === "aktuator" ? "" : `&interval=${interval}`);
  const { data } = await api(`${D}/${type}?${q}`);
  $("histCount").textContent = data.length.toLocaleString("id-ID");
  const rows = data.slice(-20).reverse();
  let head, body;
  if (type === "sensor") {
    head = `<th>Waktu</th><th class="r">pH</th><th class="r">Suhu (°C)</th><th class="r">DO (mg/L)</th><th>Status</th>`;
    body = rows.map((r) => {
      const st = KEYS.map((k) => levelOf(P[k], r[k])), w = st.includes("bad") ? "bad" : st.includes("warn") ? "warn" : st.includes("idle") ? "idle" : "ok";
      return `<tr><td class="num">${fmtDate(r.ts)}</td><td class="r num">${fmt(r.ph, 2)}</td><td class="r num">${fmt(r.suhu, 1)}</td><td class="r num">${fmt(r.do, 2)}</td><td><span class="badge ${w}">${stLabel[w]}</span></td></tr>`;
    });
  } else if (type === "aktuator") {
    head = `<th>Waktu</th><th class="r">Aerator</th><th>Heater</th><th>Pompa buang</th><th>Pompa isi</th>`;
    body = rows.map((r) => `<tr><td class="num">${fmtDate(r.ts)}</td><td class="r num">${Math.round(r.aerator)}%</td><td>${onOff(r.heater)}</td><td>${onOff(r.pompaBuang)}</td><td>${onOff(r.pompaIsi)}</td></tr>`);
  } else {
    head = `<th>Waktu</th><th>Parameter</th><th class="r">Setpoint</th><th class="r">Nilai</th><th class="r">e</th><th class="r">Δe</th><th class="r">Kp</th><th class="r">Ki</th><th class="r">Kd</th><th class="r">u</th>`;
    body = rows.map((r) => `<tr><td class="num">${fmtDate(r.ts)}</td><td>${P[r.param]?.name ?? esc(r.param)}</td><td class="r num">${fmt(r.sp, 2)}</td><td class="r num">${fmt(r.pv, 2)}</td><td class="r num">${fmt(r.e, 3)}</td><td class="r num">${fmt(r.de, 3)}</td><td class="r num">${fmt(r.kp, 2)}</td><td class="r num">${fmt(r.ki, 3)}</td><td class="r num">${fmt(r.kd, 2)}</td><td class="r num">${fmt(r.u, 1)}</td></tr>`);
  }
  $("histHead").innerHTML = `<tr>${head}</tr>`;
  $("histBody").innerHTML = body.join("") || `<tr><td colspan="10">Tidak ada data pada rentang ini.</td></tr>`;
}
$("applyFilter").addEventListener("click", safe(loadHist));
$("exportBtn").addEventListener("click", safe(async () => {
  window.location.href = `/api${D}/export.csv?type=${TYPES[$("fType").selectedIndex]}&${histQuery()}`;
}));

/* ===================== PENGUJIAN: MQTT ===================== */
let mqttCur = null, mqttHist = [], mqttDelays = [], mqttPoll = null;
function renderMqtt() {
  const s = mqttCur || {};
  const m = [["Paket dikirim", s.sent ?? 0, ""], ["Paket diterima", s.received ?? 0, ""], ["Delay rata-rata", s.avgDelayMs != null ? Math.round(s.avgDelayMs) : "—", "ms"], ["Success rate", s.successRate != null ? fmt(s.successRate, 1) : "—", "%"]];
  $("mqttMetrics").innerHTML = m.map((x) => `<div class="metric"><span>${x[0]}</span><b class="num">${x[1]}<small>${x[2]}</small></b></div>`).join("");
  const svg = $("delayChart");
  if (!mqttCur || mqttDelays.length < 2) return placeholder(svg, mqttCur ? "Menunggu paket dari ESP32…" : "Tekan Mulai sesi untuk merekam delay tiap paket dari ESP32.");
  lineChart(svg, [{ data: mqttDelays.slice(-60), color: cssVar("--water"), fill: true }], { dec: 0, min: 0 });
}
function renderMqttHist() {
  $("mqttHist").innerHTML = mqttHist.filter((r) => r.endedAt).map((r) => `<tr><td>${fmtDate(r.startedAt)}</td><td>${esc(r.location)}</td><td class="r num">${r.sent}</td><td class="r num">${r.received}</td><td class="r num">${r.avgDelayMs != null ? Math.round(r.avgDelayMs) + " ms" : "—"}</td><td class="r num">${r.lost}</td><td class="r num">${r.successRate != null ? fmt(r.successRate, 1) + "%" : "—"}</td></tr>`).join("") || `<tr><td colspan="7">Belum ada sesi.</td></tr>`;
}
function renderMqttBtn() {
  const b = $("mqttStart");
  b.textContent = mqttCur ? "Hentikan sesi" : "Mulai sesi";
  b.classList.toggle("danger", !!mqttCur);
  $("lokasi").disabled = !!mqttCur;
}
function pollMqtt() {
  clearInterval(mqttPoll);
  if (!mqttCur) return;
  mqttPoll = setInterval(safe(async () => {
    mqttCur = (await api(`${D}/tests/mqtt/current`)).data;
    if (!mqttCur) { clearInterval(mqttPoll); renderMqttBtn(); }
    renderMqtt();
  }), 2000);
}
async function loadMqtt() {
  const [cur, hist] = await Promise.all([api(`${D}/tests/mqtt/current`), api(`${D}/tests/mqtt`)]);
  mqttCur = cur.data; mqttHist = hist.data;
  renderMqttBtn(); renderMqtt(); renderMqttHist(); pollMqtt();
}
$("mqttStart").addEventListener("click", safe(async () => {
  if (mqttCur) {
    const { data } = await api(`${D}/tests/mqtt/stop`, { method: "POST" });
    mqttCur = null;
    toast(`Sesi disimpan: ${data.received}/${data.sent} paket, success rate ${fmt(data.successRate, 1)}%`);
    await loadMqtt();
  } else {
    const location = $("lokasi").value.trim();
    if (!location) throw new Error("Isi lokasi uji dulu");
    mqttCur = (await api(`${D}/tests/mqtt/start`, { method: "POST", body: { location } })).data;
    mqttDelays = [];
    toast("Sesi uji MQTT dimulai");
    renderMqttBtn(); renderMqtt(); pollMqtt();
  }
}));

/* ===================== PENGUJIAN: RESPON ===================== */
let respRows = [], respPoll = null;
const respRunning = () => respRows.find((r) => r.status === "running");
const secs = (s) => (s == null ? "—" : s < 120 ? `${fmt(s, 0)} dtk` : `${fmt(s / 60, 1)} mnt`);
function renderRespTable() {
  $("respBody").innerHTML = respRows.map((r) => {
    const p = P[r.param] || { name: r.param, unit: "", dec: 2 };
    const badge = r.status === "running" ? '<span class="badge idle">Berjalan</span>' : r.status === "stable" ? '<span class="badge ok">Stabil</span>' : '<span class="badge warn">Belum stabil</span>';
    return `<tr><td>${p.name}</td><td>${METODE[r.metode] ?? esc(r.metode)}</td><td class="r num">${fmt(r.sp, 1)} ${p.unit}</td><td class="r num">${fmt(r.initialValue, p.dec)}</td><td class="r num">${fmt(r.finalValue, p.dec)}</td><td class="r num">${r.overshootPct != null ? fmt(r.overshootPct, 1) + "%" : "—"}</td><td class="r num">${secs(r.settlingTimeS)}</td><td class="r num">${r.steadyStateErrorPct != null ? fmt(r.steadyStateErrorPct, 2) + "%" : "—"}</td><td>${badge}</td></tr>`;
  }).join("") || `<tr><td colspan="9">Belum ada pengujian.</td></tr>`;
  const run = respRunning(), b = $("respStart");
  b.textContent = run ? "Hentikan & hitung" : "Mulai rekam";
  b.classList.toggle("danger", !!run);
  for (const id of ["rParam", "rMetode", "rSp", "rBand"]) $(id).disabled = !!run;
}
async function renderRespChart() {
  const run = respRunning();
  const param = run ? run.param : KEYS[$("rParam").selectedIndex];
  // Bandingkan uji terbaru per metode untuk parameter yang dipilih (atau uji yang sedang berjalan)
  const tests = run ? [run] : ["fuzzy-pid", "pid"].map((m) => respRows.find((r) => r.param === param && r.metode === m && r.status !== "running")).filter(Boolean);
  const svg = $("respChart");
  if (!tests.length) return placeholder(svg, "Belum ada hasil uji untuk parameter ini.");
  const res = await Promise.all(tests.map((t) => api(`${D}/tests/response/${t.id}/series`)));
  const series = res.map(({ data }) => ({ data: data.series.map((s) => s.pv), color: cssVar(data.test.metode === "pid" ? "--temp" : "--teal"), w: 2.2, start: new Date(data.test.startedAt).getTime(), ts: data.series.map((s) => new Date(s.ts).getTime()), sp: data.test.sp }));
  const longest = series.reduce((a, b) => (b.ts.length > a.ts.length ? b : a));
  const xl = longest.ts.length < 2 ? [] : [0, 1, 2, 3, 4].map((j) => { const i = Math.round((j * (longest.ts.length - 1)) / 4); return [i, `${fmt((longest.ts[i] - longest.start) / 60000, 1)} mnt`]; });
  series.push({ data: longest.data.map(() => longest.sp), color: "#16332E", dash: true, w: 1.2 });
  lineChart(svg, series, { dec: P[param]?.dec === 2 ? 2 : 1, xlabels: xl, empty: run ? "Menunggu data kontrol…" : "Data seri kosong." });
}
async function loadResp() {
  respRows = (await api(`${D}/tests/response`)).data;
  renderRespTable();
  await renderRespChart();
  clearInterval(respPoll);
  if (respRunning()) respPoll = setInterval(safe(renderRespChart), 4000);
}
$("rParam").addEventListener("change", safe(async () => {
  const p = P[KEYS[$("rParam").selectedIndex]];
  if (p.sp != null) $("rSp").value = fmt(p.sp, p.dec === 2 ? 2 : 1);
  await renderRespChart();
}));
$("respStart").addEventListener("click", safe(async () => {
  const run = respRunning();
  if (run) {
    const { data } = await api(`${D}/tests/response/stop`, { method: "POST" });
    toast(`Uji selesai: ${data.status === "stable" ? "stabil" : "belum stabil"}, overshoot ${fmt(data.overshootPct, 1)}%, settling ${secs(data.settlingTimeS)}`);
  } else {
    const sp = num($("rSp").value);
    if (!isFinite(sp)) throw new Error("Setpoint tidak valid");
    await api(`${D}/tests/response/start`, { method: "POST", body: { param: KEYS[$("rParam").selectedIndex], metode: ["fuzzy-pid", "pid"][$("rMetode").selectedIndex], sp, band: [0.02, 0.05][$("rBand").selectedIndex] } });
    toast("Rekaman dimulai. Beri gangguan ke kolam sekarang.");
  }
  await loadResp();
}));

/* ===================== PERANGKAT ===================== */
function renderRaw() {
  const rows = [["pH-4502C", "GPIO34", fmt(P.ph.v, 2)], ["DS18B20", "GPIO4", P.suhu.v == null ? "—" : fmt(P.suhu.v, 1) + " °C"], ["DO DFRobot", "GPIO35", P.do.v == null ? "—" : fmt(P.do.v, 2) + " mg/L"]];
  $("rawBody").innerHTML = rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td class="r num">—</td><td class="r num">—</td><td class="r num">${r[2]}</td></tr>`).join("");
}
document.querySelectorAll(".test-act").forEach((b, i) => b.addEventListener("click", () => {
  if (state.mode !== "manual") { toast("Ubah ke mode manual dulu untuk tes aktuator."); return; }
  sendCmd("test_aktuator", { aktuator: A[i].k, duration_s: 5 });
}));
document.querySelectorAll('[aria-disabled="true"]').forEach((b) => b.addEventListener("click", () => toast("Fitur ini belum tersedia di backend.")));
$("rebootBtn").addEventListener("click", () => { if (confirm("Mulai ulang ESP32 sekarang?")) sendCmd("reboot", {}); });

/* ===================== LOG ===================== */
const SRC = { device: "ESP32", broker: "Broker", system: "Sistem" };
const EVT = {
  mqtt_config_updated: "Ubah koneksi MQTT",
  command: "Kirim perintah", command_rejected: "Perintah ditolak", command_timeout: "Perintah tidak dibalas",
  device_online: "ESP32 terhubung", device_offline: "ESP32 terputus", mqtt_connected: "Server terhubung ke broker", mqtt_disconnected: "Server terputus dari broker",
  invalid_payload: "Payload tidak valid", param_aman: "Parameter aman", param_waspada: "Parameter waspada", param_bahaya: "Parameter bahaya", sensor_error: "Sensor error",
  aktuator_on: "Aktuator nyala", aktuator_off: "Aktuator mati", mode_changed: "Mode berubah", metode_changed: "Metode berubah",
  threshold_updated: "Ubah batas status", login: "Masuk ke panel", server_start: "Server dimulai",
  mqtt_test_start: "Mulai uji MQTT", mqtt_test_stop: "Selesai uji MQTT", response_test_stop: "Selesai uji respon",
};
let logs = [], logNext = null;
function renderLog() {
  $("logBody").innerHTML = logs.map((l) => `<tr><td class="num">${fmtDate(l.at)}</td><td>${esc(l.source === "user" ? l.actor : SRC[l.source] ?? l.source)}</td><td>${esc(EVT[l.event] ?? l.event)}</td><td style="white-space:normal">${esc(l.detail)}</td></tr>`).join("") || `<tr><td colspan="4">Belum ada aktivitas.</td></tr>`;
  $("logMore").hidden = !logNext;
}
async function loadLog(more = false) {
  const r = await api(`/activity?limit=50${more && logNext ? `&before=${logNext}` : ""}`);
  logs = more ? logs.concat(r.data) : r.data;
  logNext = r.nextBefore;
  renderLog();
}
$("logMore").addEventListener("click", safe(() => loadLog(true)));

/* ===================== PENGATURAN ===================== */
function renderThresholds() {
  $("thBody").innerHTML = KEYS.map((k) => {
    const p = P[k], u = p.unit ? " " + p.unit : "";
    if (p.lo == null) return `<tr><td>${p.name}</td><td colspan="3">—</td></tr>`;
    return `<tr><td>${p.name}</td><td>${fmt(p.lo, 1)} – ${fmt(p.hi, 1)}${u}</td><td>${fmt(p.wlo, 1)} – ${fmt(p.lo, 1)} atau ${fmt(p.hi, 1)} – ${fmt(p.whi, 1)}${u}</td><td>di bawah ${fmt(p.wlo, 1)} atau di atas ${fmt(p.whi, 1)}${u}</td></tr>`;
  }).join("");
}
async function loadHealth() {
  const { data } = await api("/health");
  $("mqttSt").textContent = data.mqtt === "connected" ? "Terhubung" : "Terputus";
  $("dbSt").textContent = data.db === "ok" ? "OK" : "Error";
  $("sideMqtt").textContent = data.mqtt === "connected" ? "Broker terhubung" : "Broker terputus";
}

/* ===================== KONFIGURASI MQTT & DOKUMENTASI ===================== */
let mqttConf = null;
function espBroker() {
  const raw = (mqttConf?.espHost || `${location.hostname}:1883`).replace(/^\w+:\/\//, "");
  const [host, port] = raw.split(":");
  return { host, port: port || "1883" };
}
async function loadMqttConfig() {
  mqttConf = (await api("/mqtt/config")).data;
  $("mqUrl").value = mqttConf.url;
  $("mqClient").value = mqttConf.clientId;
  $("mqUser").value = mqttConf.username ?? "";
  $("mqPass").value = "";
  $("mqPass").placeholder = mqttConf.hasPassword ? "•••••• (kosongkan = tidak diubah)" : "tanpa password";
  $("mqEsp").value = mqttConf.espHost ?? "";
  $("mqEsp").placeholder = `${location.hostname}:1883`;
  renderDocs();
}
$("mqttForm").addEventListener("submit", safe(async (e) => {
  e.preventDefault();
  $("mqErr").hidden = true;
  const btn = $("mqSave");
  btn.disabled = true; btn.textContent = "Menyambungkan…";
  try {
    const body = { url: $("mqUrl").value.trim(), clientId: $("mqClient").value.trim(), username: $("mqUser").value.trim(), espHost: $("mqEsp").value.trim() };
    if ($("mqPass").value) body.password = $("mqPass").value;
    const { data } = await api("/mqtt/config", { method: "PUT", body });
    if (data.connected) toast("Tersimpan. Server terhubung ke broker.");
    else { $("mqErr").textContent = `Tersimpan, tapi belum terhubung: ${data.error}. Server akan terus mencoba menyambung.`; $("mqErr").hidden = false; }
    await Promise.all([loadMqttConfig(), loadHealth()]);
  } finally { btn.disabled = false; btn.textContent = "Simpan & sambungkan"; }
}));

const API_DOCS = [
  ["GET", "/api/health", "Status database, koneksi MQTT, uptime (tanpa login)"],
  ["POST", "/api/auth/login", "Login → token + cookie"],
  ["POST", "/api/auth/logout", "Hapus cookie login"],
  ["GET", "/api/auth/me", "User yang sedang login"],
  ["GET", "/api/devices/:id/latest", "Data terakhir: sensor, aktuator, kontrol, status, online, status parameter"],
  ["GET", "/api/devices/:id/stream", "Server-Sent Events: sensor, aktuator, kontrol, status, ack, event"],
  ["GET", "/api/devices/:id/events?limit=20", "Kejadian terbaru device"],
  ["GET", "/api/devices/:id/sensor?from&to&interval=raw|1m|5m|1h", "Riwayat sensor"],
  ["GET", "/api/devices/:id/aktuator?from&to", "Riwayat aktuator"],
  ["GET", "/api/devices/:id/kontrol?param&from&to&interval", "Riwayat kontrol (sp, pv, e, Δe, gain, u)"],
  ["GET", "/api/devices/:id/export.csv?type=sensor|aktuator|kontrol&from&to", "Unduh CSV"],
  ["POST", "/api/devices/:id/commands", "Kirim perintah { type, data } → status pending, lalu ok/rejected/timeout"],
  ["GET", "/api/devices/:id/commands?limit=20", "Riwayat perintah"],
  ["GET", "/api/devices/:id/settings", "Mode/metode terakhir + setpoint & gain tersimpan"],
  ["GET", "/api/thresholds", "Batas aman/waspada"],
  ["PUT", "/api/thresholds/:param", "Ubah batas { safeMin, safeMax, warnMin, warnMax }"],
  ["GET", "/api/mqtt/config", "Konfigurasi broker (tanpa password)"],
  ["PUT", "/api/mqtt/config", "Ubah broker { url, clientId, username, password?, espHost } dan sambung ulang"],
  ["POST", "/api/devices/:id/tests/mqtt/start", "Mulai uji MQTT { location }"],
  ["POST", "/api/devices/:id/tests/mqtt/stop", "Selesai uji MQTT, simpan hasil"],
  ["GET", "/api/devices/:id/tests/mqtt/current", "Hasil uji MQTT yang sedang berjalan"],
  ["GET", "/api/devices/:id/tests/mqtt", "Riwayat uji MQTT"],
  ["POST", "/api/devices/:id/tests/response/start", "Mulai uji respon { param, metode, sp, band }"],
  ["POST", "/api/devices/:id/tests/response/stop", "Selesai uji respon, hitung overshoot/settling/SSE"],
  ["GET", "/api/devices/:id/tests/response?param&metode", "Riwayat uji respon"],
  ["GET", "/api/devices/:id/tests/response/:testId/series", "Data pv & sp untuk grafik"],
  ["GET", "/api/activity?limit&before", "Log aktivitas (paginasi kursor)"],
];
function renderDocs() {
  const { host, port } = espBroker();
  document.querySelectorAll("[data-doc=host]").forEach((el) => { el.textContent = host; });
  document.querySelectorAll("[data-doc=port]").forEach((el) => { el.textContent = port; });
  document.querySelectorAll("[data-doc=dev]").forEach((el) => { el.textContent = DEV; });
  const t = (k) => `kolam/${DEV}/${k}`;
  $("docCode").textContent = `#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <sys/time.h>

const char* MQTT_HOST = "${host}";
const int   MQTT_PORT = ${port};
const char* MQTT_USER = "esp-kolam${DEV}";
const char* MQTT_PASS = "********";      // password akun ESP di broker

WiFiClient net;
PubSubClient mqtt(net);
uint32_t seqSensor = 0, seqKontrol = 0, seqAktuator = 0;
bool modeManual = false;

uint64_t nowMs() {                       // epoch ms dari NTP
  struct timeval tv; gettimeofday(&tv, nullptr);
  return (uint64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

void publishJson(const char* topic, JsonDocument& doc, bool retain = false) {
  char buf[512];
  size_t n = serializeJson(doc, buf);
  mqtt.publish(topic, (const uint8_t*)buf, n, retain);
}

void publishStatus() {
  JsonDocument d;
  d["online"] = true; d["ts"] = nowMs(); d["fw"] = "1.0.0";
  d["ip"] = WiFi.localIP().toString(); d["rssi"] = WiFi.RSSI();
  d["uptime_s"] = millis() / 1000; d["heap"] = ESP.getFreeHeap();
  publishJson("${t("status")}", d, true);           // retain
}

void onCmd(char* topic, byte* payload, unsigned int len) {
  JsonDocument cmd;
  bool ok = true; String msg = "";
  if (deserializeJson(cmd, payload, len)) return;
  String type = cmd["type"] | "";
  JsonObject data = cmd["data"];
  if (type == "set_mode") { modeManual = String(data["mode"] | "") == "manual"; }
  else if (type == "set_metode") { /* metode = data["metode"] */ }
  else if (type == "set_setpoint") { /* sp[data["param"]] = data["sp"] */ }
  else if (type == "set_gain") { /* kp/ki/kd awal untuk data["param"] */ }
  else if (type == "override") {
    if (!modeManual) { ok = false; msg = "override hanya diterima saat mode manual"; }
    else { /* set aktuator data["aktuator"] = data["value"] */ }
  }
  else if (type == "test_aktuator") { /* nyalakan data["aktuator"] selama data["duration_s"] */ }
  else if (type == "reboot") { /* tandai, restart setelah ack terkirim */ }
  else { ok = false; msg = "type tidak dikenal"; }

  JsonDocument ack;
  ack["id"] = cmd["id"]; ack["ok"] = ok; ack["msg"] = msg; ack["ts"] = nowMs();
  publishJson("${t("ack")}", ack);
}

void connectMqtt() {
  while (!mqtt.connected()) {
    // Last Will: broker mengirim {"online":false} (retain) jika ESP mati mendadak
    if (mqtt.connect("esp32-kolam${DEV}", MQTT_USER, MQTT_PASS,
                     "${t("status")}", 1, true, "{\\"online\\":false}")) {
      mqtt.subscribe("${t("cmd")}", 1);
      publishStatus();
    } else {
      delay(2000);
    }
  }
}

void setup() {
  WiFi.begin("SSID", "PASSWORD");
  while (WiFi.status() != WL_CONNECTED) delay(500);
  configTime(7 * 3600, 0, "pool.ntp.org");   // WIB
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(1024);                  // payload kontrol ±400 byte
  mqtt.setKeepAlive(15);
  mqtt.setCallback(onCmd);
}

uint32_t t2 = 0, t10 = 0, t30 = 0;
void loop() {
  connectMqtt();
  mqtt.loop();
  if (millis() - t2 >= 2000) {
    t2 = millis();
    JsonDocument s;
    s["seq"] = seqSensor++; s["ts"] = nowMs();
    s["ph"] = 7.42; s["suhu"] = 28.1; s["do"] = 5.62;   // ganti dengan bacaan sensor (null bila error)
    publishJson("${t("sensor")}", s);
    // ... publish ${t("kontrol")} (seqKontrol++) dengan isi loops[] hasil Fuzzy-PID
  }
  if (millis() - t10 >= 10000) {
    t10 = millis();
    // ... publish ${t("aktuator")} (seqAktuator++), juga langsung saat ada aktuator berubah
  }
  if (millis() - t30 >= 30000) { t30 = millis(); publishStatus(); }
}`;
  $("docTest").textContent = `# lihat semua data dari ESP32
mosquitto_sub -h ${host} -p ${port} -u <user> -P '<pass>' -t 'kolam/${DEV}/#' -v

# kirim data sensor palsu
mosquitto_pub -h ${host} -p ${port} -u esp-kolam${DEV} -P '<pass>' -t ${t("sensor")} \\
  -m "{\\"seq\\":1,\\"ts\\":$(date +%s%3N),\\"ph\\":7.4,\\"suhu\\":28.1,\\"do\\":5.6}"

# balas perintah (ambil id dari ${t("cmd")})
mosquitto_pub -h ${host} -p ${port} -u esp-kolam${DEV} -P '<pass>' -t ${t("ack")} -q 1 \\
  -m "{\\"id\\":\\"<id>\\",\\"ok\\":true,\\"msg\\":\\"\\",\\"ts\\":$(date +%s%3N)}"`;
  $("apiBody").innerHTML = API_DOCS.map(([m, path, d]) => `<tr><td><code>${m}</code></td><td><code>${esc(path)}</code></td><td>${esc(d)}</td></tr>`).join("");
}

/* ===================== LOAD AWAL ===================== */
async function loadThresholds() {
  for (const t of (await api("/thresholds")).data) if (P[t.param]) Object.assign(P[t.param], { lo: t.safeMin, hi: t.safeMax, wlo: t.warnMin, whi: t.warnMax });
  renderThresholds();
}
async function loadSettings() {
  const { data } = await api(`${D}/settings`);
  setModeMetode(data.mode, data.metode);
  for (const s of data.params) if (P[s.param]) Object.assign(P[s.param], { kp0: s.kp, ki0: s.ki, kd0: s.kd, ...(s.sp != null && P[s.param].sp == null ? { sp: s.sp } : {}) });
}

let es = null;
function connectStream() {
  es?.close();
  es = new EventSource(`/api${D}/stream`);
  const on = (ev, fn) => es.addEventListener(ev, (e) => { try { fn(JSON.parse(e.data)); } catch (err) { console.error(err); } });
  on("sensor", (s) => {
    applySensor(s);
    state.lastSeen = s.receivedAt; state.online = true;
    if (mqttCur && s.delayMs != null) { mqttDelays.push(s.delayMs); if (mqttDelays.length > 300) mqttDelays.shift(); }
    renderRaw(); renderDevice(); renderHero();
    redrawVisible();
  });
  on("kontrol", (k) => { k.loops.forEach((l) => pushKontrol(l, k.ts)); setModeMetode(k.mode, k.metode); redrawVisible(); });
  on("aktuator", (a) => { applyAktuator(a); renderActs(); });
  on("status", (s) => { applyStatus(s); renderDevice(); renderHero(); });
  on("ack", onAck);
  on("event", (e) => { events.unshift(e); renderEvents(); logs.unshift(e); renderLog(); });
}

async function boot() {
  const [me, latest] = await Promise.all([api("/auth/me"), api(`${D}/latest`)]);
  $("sideUser").textContent = me.data.username;
  $("espId").textContent = `kolam/${DEV}`;
  $("topicBase").textContent = `kolam/${DEV}/#`;
  const L = latest.data;
  state.online = L.online;
  state.lastSeen = L.lastSeenAt ? new Date(L.lastSeenAt).getTime() : null;
  if (L.status?.online) state.status = L.status;
  if (L.sensor) applySensor({ ...L.sensor, paramStatus: L.paramStatus });
  if (L.aktuator) applyAktuator(L.aktuator);
  if (L.kontrol) setModeMetode(L.kontrol.mode, L.kontrol.metode);

  const from = new Date(Date.now() - 30 * 60000).toISOString();
  const [kon, ev, cm] = await Promise.all([
    api(`${D}/kontrol?from=${encodeURIComponent(from)}`),
    api(`${D}/events?limit=20`),
    api(`${D}/commands?limit=20`),
    loadThresholds(),
    loadSettings(),
  ]);
  for (const r of kon.data) pushKontrol(r, new Date(r.ts).getTime());
  events = ev.data; cmds = cm.data;

  connectStream();
  renderEvents(); renderActs(); renderOverrides(); renderTuning(); renderCmds(); renderRaw(); renderDevice(); renderHero(); redrawVisible();
  const d0 = new Date();
  $("fTo").value = toLocalInput(d0);
  $("fFrom").value = toLocalInput(new Date(d0 - 864e5));
  await Promise.all([loadHist(), loadMqtt(), loadResp(), loadLog(), loadHealth(), loadMqttConfig()]);
}

/* ===================== LOGIN ===================== */
function showLogin() {
  es?.close();
  $("login").hidden = false;
  $("lu").focus();
}
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginErr").hidden = true;
  try {
    await api("/auth/login", { method: "POST", body: { username: $("lu").value, password: $("lpw").value } });
    $("login").hidden = true;
    $("lpw").value = "";
    await boot();
  } catch (err) {
    $("loginErr").textContent = err.message;
    $("loginErr").hidden = false;
  }
});
$("logoutBtn").addEventListener("click", safe(async () => { await api("/auth/logout", { method: "POST" }); showLogin(); }));

/* ===================== NAVIGASI & UMUM ===================== */
document.querySelectorAll(".nav button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".nav button").forEach((x) => x.removeAttribute("aria-current"));
  b.setAttribute("aria-current", "page");
  document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
  $("page-" + b.dataset.page).classList.add("active");
  window.scrollTo({ top: 0 });
  redrawVisible();
  if (b.dataset.page === "pengujian") renderRespChart().catch(() => {});
  if (b.dataset.page === "pengaturan") loadHealth().catch(() => {});
}));
function redrawVisible() {
  const id = document.querySelector(".page.active").id;
  if (id === "page-ringkasan") { renderCards(); renderTrend(); }
  if (id === "page-fuzzy") renderFuzzy();
  if (id === "page-pengujian") renderMqtt();
}

bindSeg("trendSeg", (b) => { trendKey = b.dataset.k; renderTrend(); });
bindSeg("fzSeg", (b) => { fzKey = b.dataset.k; renderFuzzy(); });
bindSeg("ruleSeg", (b) => { ruleKey = b.dataset.k; renderFuzzy(); });
bindSeg("modeSeg", (b) => sendCmd("set_mode", { mode: b.dataset.v }));
bindSeg("metodeSeg", (b) => sendCmd("set_metode", { metode: b.dataset.v }));
bindSeg("testSeg", (b) => { const m = b.dataset.k === "mqtt"; $("test-mqtt").hidden = !m; $("test-respon").hidden = m; redrawVisible(); if (!m) renderRespChart().catch(() => {}); });

// "Data terakhir": detik sejak paket terakhir
setInterval(() => {
  if (!state.lastSeen) return;
  const s = Math.round((Date.now() - state.lastSeen) / 1000);
  $("chipLast").textContent = s < 60 ? `${s} dtk lalu` : hhmmss(state.lastSeen);
}, 1000);
window.addEventListener("resize", redrawVisible);

boot().catch((e) => { if ($("login").hidden) toast(e.message); });
