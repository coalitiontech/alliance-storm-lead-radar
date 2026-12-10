/* Storm Lead Radar – dashboard logic (no build step, vanilla JS) */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "–";
  const fmtDT = (iso) => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "–";
  const money = (n) => (n || n === 0) && n > 0 ? "$" + Math.round(n).toLocaleString() : "–";
  const daysAgo = (iso) => Math.floor((Date.now() - new Date(iso)) / 864e5);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const STATUS = ["New", "Contacted", "Inspection set", "Quoted", "Won", "Not a fit"];
  const statusStore = JSON.parse(localStorage.getItem("slr-status") || "{}");

  const S = { cfg: {}, biz: null, meta: null, leads: [], storms: [], permits: [], warnings: [], sort: {}, page: { leads: 0, storms: 0, warnings: 0, permits: 0 } };
  const PAGE = 50;

  /* ---------------- theme ---------------- */
  // Dark by default to match allianceroofing.org; a saved choice wins.
  document.documentElement.dataset.theme = localStorage.getItem("slr-theme") === "light" ? "light" : "dark";
  $("#themeBtn").onclick = () => {
    const d = document.documentElement.dataset.theme === "dark";
    document.documentElement.dataset.theme = d ? "light" : "dark";
    localStorage.setItem("slr-theme", d ? "light" : "dark");
    setTiles(); renderAll(); themeLabel();
  };
  function themeLabel() { $("#themeBtn").textContent = document.documentElement.dataset.theme === "dark" ? "Light mode" : "Dark mode"; }
  themeLabel();

  /* ---------------- tabs ---------------- */
  function goTab(name) {
    $$(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
    $$(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
    $("#filters").style.display = ["client", "method"].includes(name) ? "none" : "";
    if (name === "overview" && map) setTimeout(() => map.invalidateSize(), 50);
    history.replaceState(null, "", "#" + name);
  }
  $$(".tabs button").forEach((b) => (b.onclick = () => goTab(b.dataset.tab)));
  document.addEventListener("click", (e) => { const g = e.target.closest("[data-goto]"); if (g) goTab(g.dataset.goto); });

  /* ---------------- filters ---------------- */
  const F = () => ({
    ...dateRange(), tier: $("#fTier").value, type: $("#fType").value,
    kind: $("#fKind").value, town: $("#fTown").value, basis: $("#fBasis").value, q: $("#fSearch").value.trim().toLowerCase(),
  });
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function dateRange() {
    const v = $("#fDate").value;
    if (v !== "custom") return { days: +v, from: null, to: null };
    let a = $("#fFrom").value, b = $("#fTo").value;
    if (a && b && a > b) [a, b] = [b, a];
    return { days: 0, from: a ? new Date(a + "T00:00:00").getTime() : null, to: b ? new Date(b + "T23:59:59.999").getTime() : null };
  }
  function syncRange() {
    const custom = $("#fDate").value === "custom";
    $$(".filters .range").forEach((l) => (l.hidden = !custom));
    if (custom && !$("#fFrom").value && !$("#fTo").value && S.meta?.window) {
      $("#fFrom").value = S.meta.window.from; $("#fTo").value = S.meta.window.to;
    }
  }
  const inWindow = (iso, f) => {
    if (f.days) return daysAgo(iso) <= f.days;
    if (f.from === null && f.to === null) return true;
    const t = new Date(iso).getTime();
    return (f.from === null || t >= f.from) && (f.to === null || t <= f.to);
  };
  function filtLeads() {
    const f = F();
    return S.leads.filter((l) => inWindow(l.date, f) && (!f.tier || l.tier === f.tier) && (!f.type || l.property_type === f.type)
      && (!f.kind || l.storm_kind === f.kind) && (!f.town || l.nearest_service_town === f.town)
      && (!f.basis || l.lead_basis === f.basis)
      && (!f.q || [l.address, l.city, l.owner, l.parcel_id, l.county, l.storm_location].join(" ").toLowerCase().includes(f.q)));
  }
  function filtStorms() {
    const f = F();
    return S.storms.filter((s) => inWindow(s.time, f) && (!f.kind || s.kind === f.kind) && (!f.town || s.nearest_town === f.town)
      && (!f.q || [s.location, s.county, s.remark, s.nearest_town].join(" ").toLowerCase().includes(f.q)));
  }
  function filtWarnings() {
    const f = F();
    return S.warnings.filter((w) => inWindow(w.issue, f) && (!f.kind || w.kind === f.kind) && (!f.town || w.towns.includes(f.town))
      && (!f.basis || (f.basis === "Warning only" ? !w.confirmed : w.confirmed))
      && (!f.q || [w.label, w.towns.join(" "), w.counties.join(" "), w.id].join(" ").toLowerCase().includes(f.q)));
  }
  function filtPermits() {
    const f = F();
    return S.permits.filter((p) => inWindow(p.date, f) && (!f.tier || p.tier === f.tier) && (!f.type || p.property_type === f.type)
      && (!f.town || f.town === "Raleigh")
      && (!f.q || [p.address, p.owner, p.contractor, p.description, p.id].join(" ").toLowerCase().includes(f.q)));
  }
  $("#fDate").addEventListener("change", syncRange);
  ["#fFrom", "#fTo"].forEach((s) => $(s).addEventListener("change", () => { resetPages(); renderAll(); }));
  ["#fDate", "#fTier", "#fType", "#fKind", "#fTown", "#fBasis"].forEach((s) => $(s).addEventListener("change", () => { resetPages(); renderAll(); }));
  let qt; $("#fSearch").addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(() => { resetPages(); renderAll(); }, 200); });
  $("#resetBtn").onclick = () => { $("#fDate").value = "0"; $("#fFrom").value = $("#fTo").value = ""; syncRange(); ["#fTier", "#fType", "#fKind", "#fTown", "#fBasis", "#fSearch"].forEach((s) => ($(s).value = "")); resetPages(); renderAll(); };
  const resetPages = () => (S.page = { leads: 0, storms: 0, warnings: 0, permits: 0 });

  /* ---------------- tooltip ---------------- */
  const tip = $("#tip");
  const showTip = (e, html) => { tip.innerHTML = html; tip.classList.add("show"); moveTip(e); };
  const moveTip = (e) => { const w = tip.offsetWidth, h = tip.offsetHeight; let x = e.clientX + 14, y = e.clientY + 14; if (x + w > innerWidth - 8) x = e.clientX - w - 14; if (y + h > innerHeight - 8) y = e.clientY - h - 14; tip.style.left = x + "px"; tip.style.top = y + "px"; };
  const hideTip = () => tip.classList.remove("show");

  /* ---------------- map ---------------- */
  let map, tiles, layers = {};
  function setTiles() {
    if (!map) return;
    if (tiles) map.removeLayer(tiles);
    const dark = document.documentElement.dataset.theme === "dark";
    const base = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/";
    tiles = L.tileLayer(base + (dark ? "World_Dark_Gray_Base" : "World_Light_Gray_Base") + "/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 16, attribution: "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors" }).addTo(map);
  }
  function initMap() {
    map = L.map("map", { preferCanvas: true, zoomControl: true }).setView([35.72, -78.1], 9);
    setTiles();
    layers.towns = L.layerGroup().addTo(map);
    layers.storms = L.layerGroup().addTo(map);
    layers.warnings = L.layerGroup();
    layers.focus = L.layerGroup().addTo(map);
    layers.leads = L.layerGroup().addTo(map);
    const hq = L.marker(S.meta.hq, { icon: L.divIcon({ className: "", html: '<div class="hq-marker"></div>', iconSize: [16, 16] }) })
      .bindPopup(`<b>Alliance Roofing HQ</b><br>${esc(S.biz.address)}<br>${esc(S.biz.phone)}`).addTo(map);
    hq.setZIndexOffset(1000);
    Object.entries(S.meta.towns).forEach(([t, ll]) => L.circleMarker(ll, { radius: 3, color: css("--axis"), weight: 1, fillOpacity: .6 }).bindTooltip(t).addTo(layers.towns));
    L.control.layers(null, { "Property leads": layers.leads, "Storm reports": layers.storms, "NWS warning polygons": layers.warnings, "Service towns": layers.towns }, { collapsed: true }).addTo(map);
    $("#mapLegend").innerHTML =
      `<span><i style="background:var(--hot)"></i>Hot</span><span><i style="background:var(--warm)"></i>Warm</span><span><i style="background:var(--cool)"></i>Cool</span>` +
      `<span style="color:var(--hail)"><i class="tri"></i><span style="color:var(--ink-2)">Hail</span></span><span style="color:var(--wind)"><i class="tri"></i><span style="color:var(--ink-2)">Wind</span></span><span style="color:var(--tornado)"><i class="tri"></i><span style="color:var(--ink-2)">Tornado</span></span><span><i class="sq" style="background:var(--ink)"></i>HQ</span><span><i class="sq" style="background:transparent;border:1.5px dashed var(--ink-2)"></i>Warning (toggle in layers)</span>`;
  }
  function renderMap(leads, storms, warnings) {
    if (!map) return;
    layers.leads.clearLayers(); layers.storms.clearLayers(); layers.warnings.clearLayers();
    const wk = { Hail: "--hail", Wind: "--wind", Tornado: "--tornado", Ice: "--axis" };
    warnings.filter((w) => w.geometry).forEach((w) => {
      L.polygon(w.geometry.map((ring) => ring.map(([lo, la]) => [la, lo])), { color: css(wk[w.kind]), weight: 1.5, dashArray: "5 4", fillOpacity: w.confirmed ? .04 : .1 })
        .bindPopup(`<b>${esc(w.label)}</b><br>${fmtDT(w.issue)} – ${fmtDT(w.expire)}<br>${w.confirmed ? `Confirmed by ${w.report_count} storm report(s)` : "No storm report filed: warning-only leads"}<br>${esc(w.towns.join(", "))}`)
        .addTo(layers.warnings);
    });
    const tierC = { Hot: css("--hot"), Warm: css("--warm"), Cool: css("--cool") };
    const ring = css("--surface");
    // draw cool first so hot sit on top
    [...leads].sort((a, b) => a.score - b.score).slice(-4000).forEach((l) => {
      L.circleMarker([l.lat, l.lon], { radius: l.tier === "Hot" ? 5 : 4, color: ring, weight: 1, fillColor: tierC[l.tier], fillOpacity: .95 })
        .on("click", () => openLead(l))
        .bindTooltip(`<b>${esc(l.address || "Parcel " + l.parcel_id)}</b><br>${l.tier} · score ${l.score}<br>${esc(l.storm_label)} · ${fmtDate(l.date)}`)
        .addTo(layers.leads);
    });
    const kc = { Hail: "--hail", Wind: "--wind", Tornado: "--tornado", Ice: "--axis" };
    storms.forEach((s) => {
      L.circle([s.lat, s.lon], { radius: s.radius_mi * 1609, color: css(kc[s.kind]), weight: 1, opacity: .6, fillOpacity: .06, interactive: false }).addTo(layers.storms);
      L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "", html: `<svg width="14" height="12" viewBox="0 0 14 12"><path d="M7 1 13 11H1Z" fill="var(${kc[s.kind]})" stroke="var(--surface)" stroke-width="1.5" stroke-linejoin="round"/></svg>`, iconSize: [14, 12], iconAnchor: [7, 6] }) })
        .bindPopup(`<b>${esc(s.label)}</b> · ${esc(s.location)} (${esc(s.county)} Co.)<br>${fmtDT(s.time)}<br><span style="color:var(--ink-2)">${esc(s.remark || "")}</span><br><a href="${esc(s.source_url)}" target="_blank" rel="noopener">NWS product</a>`)
        .addTo(layers.storms);
    });
  }

  /* ---------------- KPIs & lists ---------------- */
  function kpi(label, value, note) { return `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div>${note ? `<div class="note">${note}</div>` : ""}</div>`; }
  function renderOverview(leads, storms, permits, warnings) {
    const hot = leads.filter((l) => l.tier === "Hot").length;
    const com = leads.filter((l) => l.property_type === "Commercial").length;
    const hail = storms.filter((s) => s.kind === "Hail").length;
    const last = S.storms[0];
    const pipeline = leads.filter((l) => l.tier !== "Cool").length;
    $("#kpis").innerHTML =
      kpi("Property leads", leads.length.toLocaleString(), `${pipeline.toLocaleString()} rated Hot or Warm`) +
      kpi("Hot leads", hot.toLocaleString(), "Score 70+ · contact first") +
      kpi("Commercial properties", com.toLocaleString(), "Bigger tickets, entity owners") +
      kpi("Storm reports", storms.length.toLocaleString(), `${hail} hail · ${storms.filter((s) => s.kind === "Wind").length} wind · ${storms.filter((s) => s.kind === "Tornado").length} tornado<br>+ ${warnings.length} NWS warnings (${warnings.filter((w) => !w.confirmed).length} with no report)`) +
      kpi("Permit signals", permits.length.toLocaleString(), "Raleigh roof/exterior") +
      kpi("Last qualifying storm", last ? daysAgo(last.time) + "d ago" : "–", last ? `${esc(last.label)} · ${esc(last.location)}` : "");

    $("#topLeads").innerHTML = leads.slice().sort((a, b) => b.score - a.score || new Date(b.date) - new Date(a.date)).slice(0, 7).map((l, i) =>
      `<li data-lead="${esc(l.id)}"><span class="badge tier-${l.tier}">${l.score}</span><div class="main"><div class="t1">${esc(l.address || "Parcel " + l.parcel_id)}, ${esc(l.city)}</div>
       <div class="t2">${esc(l.owner)} · ${esc(l.property_type)} · ${esc(l.storm_label)} ${l.distance_to_report_mi} mi away · ${fmtDate(l.date)}${l.year_built ? " · built " + l.year_built : ""}</div></div></li>`).join("") || `<li class="empty">No leads match these filters.</li>`;
    $$("#topLeads [data-lead]").forEach((li) => (li.onclick = () => openLead(S.leads.find((l) => l.id === li.dataset.lead))));

    $("#topStorms").innerHTML = storms.slice(0, 6).map((s) =>
      `<li data-storm="${esc(s.id)}"><span class="kind ${s.kind}"></span><div class="main"><div class="t1">${esc(s.label)} · ${esc(s.location)}</div>
       <div class="t2">${fmtDT(s.time)} · ${esc(s.county)} Co. · ${s.miles_from_hq} mi from HQ</div></div></li>`).join("") || `<li class="empty">No storms in this window.</li>`;
    $$("#topStorms [data-storm]").forEach((li) => (li.onclick = () => { const s = S.storms.find((x) => x.id === li.dataset.storm); map.setView([s.lat, s.lon], 13); }));

    renderMonthChart(storms);
    renderTownChart(leads);
  }

  /* ---------------- charts (hand-rolled SVG) ---------------- */
  function renderMonthChart(storms) {
    const kinds = [["Hail", "--hail"], ["Wind", "--wind"], ["Tornado", "--tornado"]];
    $("#monthLegend").innerHTML = kinds.map(([k, v]) => `<span><i class="sq" style="background:var(${v})"></i>${k}</span>`).join("");
    const months = [];
    const now = new Date(); for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push(d); }
    const key = (d) => d.getFullYear() + "-" + d.getMonth();
    const counts = Object.fromEntries(months.map((m) => [key(m), { Hail: 0, Wind: 0, Tornado: 0 }]));
    storms.forEach((s) => { const d = new Date(s.time); const k = key(new Date(d.getFullYear(), d.getMonth(), 1)); if (counts[k] && counts[k][s.kind] !== undefined) counts[k][s.kind]++; });
    const W = 620, H = 260, P = { l: 34, r: 8, t: 10, b: 26 };
    const max = Math.max(4, ...months.map((m) => Object.values(counts[key(m)]).reduce((a, b) => a + b, 0)));
    const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw);
    const nTicks = Math.ceil(max / step), nice = step * nTicks;
    const bw = (W - P.l - P.r) / months.length, y = (v) => H - P.b - (v / nice) * (H - P.t - P.b);
    let g = "";
    for (let i = 0; i <= nTicks; i++) { const v = step * i; g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)"/><text x="${P.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`; }
    months.forEach((m, i) => {
      const c = counts[key(m)]; let acc = 0; const x = P.l + i * bw + bw * 0.18, w = bw * 0.64;
      const segs = kinds.filter(([k]) => c[k] > 0);
      segs.forEach(([k, v], j) => {
        const y0 = y(acc), y1 = y(acc + c[k]); acc += c[k];
        const top = j === segs.length - 1; const h = Math.max(0, y0 - y1 - (j > 0 ? 2 : 0));
        const r = top ? Math.min(4, h / 2, w / 2) : 0;
        const yy = y1, bot = y1 + h;
        g += `<path d="M${x},${bot}V${yy + r}${r ? `Q${x},${yy} ${x + r},${yy}` : ""}H${x + w - r}${r ? `Q${x + w},${yy} ${x + w},${yy + r}` : ""}V${bot}Z" fill="var(${v})"/>`;
      });
      const tot = c.Hail + c.Wind + c.Tornado;
      g += `<rect x="${P.l + i * bw}" y="${P.t}" width="${bw}" height="${H - P.t - P.b}" fill="transparent" data-m="${i}"/>`;
      g += `<text x="${P.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${m.toLocaleString("en-US", { month: "short" })}</text>`;
      months[i].tip = `<b>${m.toLocaleString("en-US", { month: "long", year: "numeric" })}</b><br>${kinds.map(([k, v]) => `<span class="kind ${k}">${k}: ${c[k]}</span>`).join("<br>")}<br>Total: ${tot}`;
    });
    g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--axis)"/>`;
    $("#monthChart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Storm reports per month by type">${g}</svg>`;
    $$("#monthChart rect[data-m]").forEach((r) => { r.onmousemove = (e) => showTip(e, months[+r.dataset.m].tip); r.onmouseleave = hideTip; });
  }
  function renderTownChart(leads) {
    const by = {}; leads.forEach((l) => { const t = l.nearest_service_town; by[t] = by[t] || { n: 0, hot: 0 }; by[t].n++; if (l.tier === "Hot") by[t].hot++; });
    const rows = Object.entries(by).sort((a, b) => b[1].n - a[1].n).slice(0, 10);
    $("#townNote").textContent = rows.length ? "Top 10 by lead count" : "";
    if (!rows.length) { $("#townChart").innerHTML = `<div class="empty">No leads in this window.</div>`; return; }
    const W = 620, rh = 24, P = { l: 110, r: 60, t: 4 }, H = P.t + rows.length * rh + 6;
    const max = rows[0][1].n, x = (v) => (v / max) * (W - P.l - P.r);
    let g = "";
    rows.forEach(([t, v], i) => {
      const yy = P.t + i * rh, w = Math.max(2, x(v.n)), r = Math.min(4, w / 2);
      g += `<text x="${P.l - 8}" y="${yy + 15}" text-anchor="end" style="fill:var(--ink)">${esc(t)}</text>`;
      g += `<path d="M${P.l},${yy + 4}H${P.l + w - r}Q${P.l + w},${yy + 4} ${P.l + w},${yy + 4 + r}V${yy + 18 - r}Q${P.l + w},${yy + 18} ${P.l + w - r},${yy + 18}H${P.l}Z" fill="var(--ink-2)"/>`;
      g += `<text x="${P.l + w + 6}" y="${yy + 15}">${v.n.toLocaleString()}</text>`;
      g += `<rect x="0" y="${yy}" width="${W}" height="${rh}" fill="transparent" data-t="${i}"/>`;
    });
    g += `<line x1="${P.l}" x2="${P.l}" y1="0" y2="${H - 4}" stroke="var(--axis)"/>`;
    $("#townChart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Leads by nearest service town">${g}</svg>`;
    $$("#townChart rect[data-t]").forEach((r) => { const [t, v] = rows[+r.dataset.t]; r.onmousemove = (e) => showTip(e, `<b>${esc(t)}</b><br>${v.n} leads · ${v.hot} hot`); r.onmouseleave = hideTip; r.onclick = () => { $("#fTown").value = t; resetPages(); renderAll(); }; r.style.cursor = "pointer"; });
  }

  /* ---------------- tables ---------------- */
  const tierBadge = (t, s) => `<span class="badge tier-${t}">${t}${s !== undefined ? " · " + s : ""}</span>`;
  const LEAD_COLS = [
    ["score", "Quality", (l) => tierBadge(l.tier, l.score), "nw"],
    ["date", "Storm date", (l) => fmtDate(l.date), "nw"],
    ["address", "Property", (l) => `<b>${esc(l.address || "Parcel " + l.parcel_id)}</b><br><span class="muted small">${esc(l.city)} · ${esc(l.county)} Co.</span>`],
    ["property_type", "Type", (l) => `${esc(l.property_type)}<br><span class="muted small">${esc(l.land_use || "")}</span>`],
    ["storm_kind", "Storm", (l) => `<span class="kind ${l.storm_kind}">${esc(l.storm_label)}</span><br><span class="muted small">${l.lead_basis === "Warning only" ? '<span class="chip">warning only</span> ' + esc(l.storm_location) : `${l.distance_to_report_mi} mi · ${esc(l.storm_location)}`}</span>`],
    ["year_built", "Built", (l) => l.year_built || "–", "num"],
    ["parcel_value", "Value", (l) => money(l.parcel_value), "num"],
    ["owner", "Owner / contact", (l) => `${esc(l.owner)}${l.absentee_owner ? ' <span class="chip">absentee</span>' : ""}<br><span class="muted small">${l.mailing_address ? "Mail: " + esc(l.mailing_address) : "Door-knock / mailer"}</span>`],
    ["source", "Source", (l) => `<span class="small" title="${esc(l.source)}">NOAA LSR + parcels</span>`],
    ["status", "Status", (l) => statusSel(l.id)],
  ];
  const STORM_COLS = [
    ["time", "Date / time", (s) => fmtDT(s.time), "nw"],
    ["kind", "Type", (s) => `<span class="kind ${s.kind}">${esc(s.label)}</span>`],
    ["location", "Location", (s) => `<b>${esc(s.location)}</b><br><span class="muted small">${esc(s.county)} Co. · near ${esc(s.nearest_town)}</span>`],
    ["miles_from_hq", "From HQ", (s) => s.miles_from_hq + " mi", "num"],
    ["lead_count", "Leads", (s) => (s.lead_count || 0).toLocaleString(), "num"],
    ["remark", "NWS remark", (s) => `<span class="small">${esc(s.remark || "–")}</span>`],
    ["reported_by", "Reported by", (s) => esc(s.reported_by || "–")],
    ["source", "Source", (s) => `<a href="${esc(s.source_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(s.nws_office)} LSR</a>`],
  ];
  const WARN_COLS = [
    ["issue", "Issued", (w) => fmtDT(w.issue), "nw"],
    ["kind", "Warning", (w) => `<span class="kind ${w.kind}">${esc(w.type)}</span><br><span class="muted small">${esc(w.scope)}</span>`],
    ["severity", "Tags", (w) => esc([w.hailtag ? `${w.hailtag}" hail` : "", w.windtag ? `${w.windtag} mph` : "", w.tornadotag || "", w.damagetag ? w.damagetag + " damage" : ""].filter(Boolean).join(" · ") || "–")],
    ["towns", "Service towns covered", (w) => `<span class="small">${esc(w.towns.join(", "))}</span><br><span class="muted small">${esc(w.counties.join(", "))} Co.</span>`],
    ["confirmed", "Confirmed?", (w) => w.confirmed ? `Yes: ${w.report_count} report${w.report_count > 1 ? "s" : ""}` : (w.severity ? "<b>No report filed</b>" : "No (advisory)")],
    ["lead_count", "Warning-only leads", (w) => w.lead_count ? w.lead_count.toLocaleString() : "–", "num"],
    ["source", "Source", (w) => `<a href="${esc(w.source_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(w.wfo)} VTEC</a>`],
  ];
  const PERMIT_COLS = [
    ["score", "Quality", (p) => tierBadge(p.tier, p.score), "nw"],
    ["date", "Issued", (p) => fmtDate(p.date), "nw"],
    ["address", "Property", (p) => `<b>${esc(p.address)}</b><br><span class="muted small">${esc(p.city)} ${esc(p.zip)}</span>`],
    ["property_type", "Type", (p) => esc(p.property_type)],
    ["description", "Work", (p) => `<span class="small">${esc(p.description)}</span>`],
    ["est_project_cost", "Est. cost", (p) => money(p.est_project_cost), "num"],
    ["owner", "Owner", (p) => esc(p.owner)],
    ["contractor", "Contractor (competitor)", (p) => `${esc(p.contractor || "Owner/none listed")}<br><span class="muted small">${esc([p.contractor_phone, p.contractor_email].filter(Boolean).join(" · "))}</span>`],
    ["source", "Source", (p) => `<span class="small" title="${esc(p.source)}">Raleigh permits</span>`],
  ];
  function statusSel(id) {
    const v = statusStore[id] || "New";
    return `<select class="status-sel" data-status="${esc(id)}" onclick="event.stopPropagation()">${STATUS.map((s) => `<option${s === v ? " selected" : ""}>${s}</option>`).join("")}</select>`;
  }
  document.addEventListener("change", (e) => { const s = e.target.closest("[data-status]"); if (s) { statusStore[s.dataset.status] = s.value; localStorage.setItem("slr-status", JSON.stringify(statusStore)); } });

  function sortRows(rows, key, def) {
    const st = S.sort[key] || def; if (!st) return rows;
    const [k, dir] = st; const m = dir === "asc" ? 1 : -1;
    return rows.slice().sort((a, b) => { let x = k === "status" ? statusStore[a.id] || "New" : a[k], y = k === "status" ? statusStore[b.id] || "New" : b[k]; if (x == null) return 1; if (y == null) return -1; return (x > y ? 1 : x < y ? -1 : 0) * m; });
  }
  function renderTable(el, pager, key, cols, rows, def, onRow) {
    rows = sortRows(rows, key, def);
    const st = S.sort[key] || def; const pages = Math.max(1, Math.ceil(rows.length / PAGE)); S.page[key] = Math.min(S.page[key], pages - 1);
    const slice = rows.slice(S.page[key] * PAGE, (S.page[key] + 1) * PAGE);
    el.innerHTML = `<thead><tr>${cols.map(([k, h]) => `<th data-k="${k}"${st && st[0] === k ? ` data-dir="${st[1]}"` : ""}>${h}</th>`).join("")}</tr></thead>
      <tbody>${slice.map((r, i) => `<tr data-i="${i}">${cols.map(([, , f, c]) => `<td${c ? ` class="${c}"` : ""}>${f(r)}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}" class="empty">Nothing matches these filters.</td></tr>`}</tbody>`;
    $$("th", el).forEach((th) => (th.onclick = () => { const cur = S.sort[key] || def; S.sort[key] = [th.dataset.k, cur && cur[0] === th.dataset.k && cur[1] === "desc" ? "asc" : "desc"]; renderAll(); }));
    $$("tbody tr[data-i]", el).forEach((tr) => (tr.onclick = () => onRow(slice[+tr.dataset.i])));
    pager.innerHTML = `${rows.length ? S.page[key] * PAGE + 1 : 0}–${Math.min(rows.length, (S.page[key] + 1) * PAGE)} of ${rows.length.toLocaleString()} <button ${S.page[key] ? "" : "disabled"} data-p="-1">Previous</button><button ${S.page[key] < pages - 1 ? "" : "disabled"} data-p="1">Next</button>`;
    $$("button[data-p]", pager).forEach((b) => (b.onclick = () => { S.page[key] += +b.dataset.p; renderAll(); el.parentElement.scrollTop = 0; }));
  }

  /* ---------------- drawer ---------------- */
  function openDrawer(html) { $("#drawerBody").innerHTML = html; $("#drawer").classList.add("open"); $("#drawer").setAttribute("aria-hidden", "false"); $("#scrim").classList.add("show"); $("#drawer").scrollTop = 0; }
  function closeDrawer() { $("#drawer").classList.remove("open"); $("#drawer").setAttribute("aria-hidden", "true"); $("#scrim").classList.remove("show"); }
  $("#drawerClose").onclick = closeDrawer; $("#scrim").onclick = closeDrawer; addEventListener("keydown", (e) => e.key === "Escape" && closeDrawer());
  const kv = (pairs) => `<dl class="kv">${pairs.filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;

  function drafts(l) {
    const b = S.biz; const first = b.offers[0]; const storm = `${l.storm_label.toLowerCase()} reported near ${l.storm_location} on ${fmtDate(l.date)}`;
    const salutation = l.owner_is_entity ? `Hello ${titleCase(l.owner)} team,` : "Hello neighbor,";
    const fin = "0% financing for 24 months through GreenSky (for qualified buyers)";
    return {
      "Mailer / door hanger": `${salutation}

The National Weather Service confirmed ${storm}, about ${l.distance_to_report_mi} miles from ${l.address || "your property"}.

Hail and wind damage often isn't visible from the ground, and insurance claims have filing deadlines. Alliance Roofing is a local, family-owned Wilson roofer and a HAAG-certified inspector. We'll check your roof for free, same or next day, and document anything we find for your insurer.

  • CertainTeed Shingle Master · Owens Corning Preferred · BBB A+
  • Lifetime labor warranty
  • ${fin}
  • Military, senior and first-responder discounts

Call ${b.phone} or email ${b.email} to book your free inspection.
Alliance Roofing · ${b.address}`,
      "Phone / door script": `Hi, this is ___ with Alliance Roofing. We're local, at 505 Clyde Ave in Wilson.
The Weather Service logged ${storm}, right near ${l.address || "your street"}.
${l.year_built ? `Homes built around ${l.year_built} often have older roofs that take more damage from storms like this. ` : ""}We're offering free roof inspections in the neighborhood this week, and we photo-document everything so you have it for insurance if you need it.
Would a quick 20-minute look on [day] or [day] work better for you?

(If they mention insurance: we help with documentation and can meet the adjuster on site.)
(If they hesitate: no obligation, no pressure. We'll leave our card. ${b.phone}.)`,
      "Commercial email": `Subject: Free post-storm roof assessment for ${l.address || "your property"}

${salutation}

The NWS confirmed ${storm}, within ${l.distance_to_report_mi} miles of your property at ${l.address || "[address]"}${l.city ? ", " + l.city : ""}.

On commercial roofs, small punctures and lifted flashing can turn into interior leaks and tenant problems weeks later. Alliance Roofing provides free HAAG-certified storm assessments with a photo report you can give to your insurer or property manager.

We handle commercial roofing, repairs, replacement, flashing, gutters and siding across eastern North Carolina, with lifetime labor warranties.

Could we schedule a 30-minute walk-through this week?

Best,
___
Alliance Roofing · ${b.phone} · ${b.email}
${b.website}`,
    };
  }
  const titleCase = (s) => (s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  /* ---------------- business phone lookup (Google Places, live) ----------------
     Runs only for business-owned properties, only when a lead is opened, and only if the
     encrypted bundle carries a Places key. Results are not stored: Google's terms forbid
     caching Places content, so each lookup is fetched fresh and kept in memory for the visit. */
  const BIZ_STOP = new Set("LLC INC LP LLP LTD PLLC PA CO CORP CORPORATION COMPANY THE OF AND TRUST BORROWER OWNER NC".split(" "));
  const bizTokens = (n) => (n || "").toUpperCase().split(" & ")[0].replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter((t) => t.length > 1 && !BIZ_STOP.has(t));
  const bizCache = new Map();
  const isBizOwner = (owner, entity) => entity && owner && !/^Private owner/.test(owner);
  const bizSlot = (owner, entity) => isBizOwner(owner, entity) ? `<span id="bizContact" class="muted">Looking up business listing…</span>` : null;
  async function bizLookup(owner, mailing) {
    const el = $("#bizContact"); if (!el) return;
    const key = S.cfg.places_key;
    if (!key) { el.textContent = "Business phone lookup is not configured for this build."; return; }
    const q = `${owner.split(" & ")[0]} ${mailing && !/^On file/.test(mailing) ? mailing : ""}`.trim();
    try {
      if (!bizCache.has(q)) {
        bizCache.set(q, fetch("https://places.googleapis.com/v1/places:searchText", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key,
            "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri,places.googleMapsUri,places.businessStatus" },
          body: JSON.stringify({ textQuery: q, pageSize: 5, regionCode: "US" }),
        }).then(async (r) => { if (!r.ok) throw new Error("HTTP " + r.status); return (await r.json()).places || []; }));
      }
      const places = await bizCache.get(q);
      if ($("#bizContact") !== el) return; // drawer moved on to another record
      // Mailing addresses often start with a managing company ("WEINSTEIN PROPERTIES, 3951 ..."), which is the
      // party that actually answers the phone, so it counts as a valid name match too.
      const coName = (mailing || "").match(/^([^,\d][^,]*), \d/)?.[1] || "";
      const wants = [bizTokens(owner), bizTokens(coName)].filter((w) => w.length), mailNo = (mailing || "").match(/(?:^|, )(\d{1,6}) /)?.[1];
      const ranked = places.map((pl) => {
        const have = new Set(bizTokens(pl.displayName?.text));
        const name = Math.max(0, ...wants.map((w) => w.filter((t) => have.has(t)).length / w.length));
        const addr = !!mailNo && (pl.formattedAddress || "").startsWith(mailNo + " ");
        return { pl, name, addr };
      }).filter((x) => x.name >= 0.6 || (x.addr && x.name >= 0.34)).sort((a, b) => b.addr - a.addr || b.name - a.name);
      const best = ranked.find((x) => x.pl.nationalPhoneNumber) || ranked[0];
      if (!best) { el.textContent = "No Google business listing matched this owner."; return; }
      const { pl, addr } = best;
      const site = pl.websiteUri ? pl.websiteUri.replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "") : "";
      el.className = "";
      el.innerHTML = `${pl.nationalPhoneNumber ? `<a href="tel:${esc(pl.nationalPhoneNumber.replace(/[^\d+]/g, ""))}" class="mono">${esc(pl.nationalPhoneNumber)}</a>` : "No phone on the listing"}${site ? ` · <a href="${esc(pl.websiteUri)}" target="_blank" rel="noopener">${esc(site)}</a>` : ""}
        <br><span class="muted small">${esc(pl.displayName?.text || "")}, ${esc(pl.formattedAddress || "")}${pl.businessStatus && pl.businessStatus !== "OPERATIONAL" ? " · " + esc(pl.businessStatus.replace(/_/g, " ").toLowerCase()) : ""}</span>
        <br><span class="small">${addr ? "Listing address matches the owner's mailing address." : "Matched on name only. Confirm it's the same company before calling."}</span>
        <br><span class="muted small">Business listing from Google Maps · <a href="${esc(pl.googleMapsUri)}" target="_blank" rel="noopener">View listing</a></span>`;
    } catch (e) {
      bizCache.delete(q);
      if ($("#bizContact") === el) el.textContent = `Business lookup failed (${e.message}).`;
    }
  }

  function openLead(l) {
    if (!l) return;
    const d = drafts(l); const names = Object.keys(d); const def = l.property_type === "Commercial" ? 2 : 0;
    const look = (l.contact.lookup || []).map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)}</a>`).join("<br>");
    openDrawer(`
      <div class="chips" style="margin-bottom:8px">${tierBadge(l.tier, l.score)} <span class="chip">${esc(l.property_type)}</span> <span class="kind ${l.storm_kind}">${esc(l.storm_label)}</span></div>
      <h2 style="font-size:20px">${esc(l.address || "Parcel " + l.parcel_id)}</h2>
      <p class="muted" style="margin:2px 0 12px">${esc(l.city)}, NC · ${esc(l.county)} County · nearest service town: ${esc(l.nearest_service_town)}</p>
      <div class="actions" style="margin-bottom:12px"><a href="${esc(l.maps_url)}" target="_blank" rel="noopener"><button type="button">Open in Google Maps</button></a> ${statusSel(l.id)}</div>
      <h3>Why this lead</h3><ul class="reasons">${l.score_reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      <h3>Storm event</h3>${l.lead_basis === "Warning only"
        ? kv([["Basis", "NWS warning only. No storm report was filed inside the warned area, so damage is possible but unconfirmed."], ["Issued", fmtDT(l.date) + ` (${l.days_since_storm} days ago)`], ["Warning", esc(l.storm_label)], ["Area", esc(l.storm_location)], ["Warnings hit", l.storm_hits > 1 ? l.storm_hits + " separate warnings" : "1"], ["Details", `<button class="link" type="button" data-warn="${esc(l.storm_id)}">Open warning</button>`]])
        : kv([["Basis", "Confirmed NWS storm report"], ["Date", fmtDT(l.date) + ` (${l.days_since_storm} days ago)`], ["Type", esc(l.storm_label)], ["Reported at", esc(l.storm_location)], ["Distance", l.distance_to_report_mi + " mi from report"], ["Storm hits", l.storm_hits > 1 ? l.storm_hits + " separate reports nearby" : "1"]])}
      <h3>Property (county tax record)</h3>${kv([["Parcel ID", esc(l.parcel_id)], ["Land use", esc(l.land_use)], ["Year built", l.year_built ? `${l.year_built} (~${l.est_roof_age} yrs)` : "–"], ["Assessed value", money(l.parcel_value)], ["Building value", money(l.building_value)], ["Acres", l.acres], ["Last sale", l.last_sale]])}
      <h3>Owner &amp; contact</h3>${kv([["Owner of record", esc(l.owner)], ["Mailing address", esc(l.mailing_address || "–")], ["Absentee owner", l.absentee_owner ? "Yes, likely landlord or investor" : "No, owner-occupied"], ["Phone / email", bizSlot(l.owner, l.owner_is_entity) || "Not in public records. Use the mailer, a door knock or a licensed skip-trace."], ["Look up", look || "–"]])}
      <h3>Source</h3>${kv([["Lead source", esc(l.source)], ["Storm data", l.lead_basis === "Warning only" ? "NWS warning (IEM VTEC archive)" : "NOAA/NWS Local Storm Report"], ["Property data", "NC OneMap statewide parcels (county assessor)"]])}
      <h3>Outreach draft</h3>
      <div class="seg" id="segDraft">${names.map((n, i) => `<button type="button" data-d="${i}" class="${i === def ? "on" : ""}">${n}</button>`).join("")}</div>
      <textarea class="draft" id="draftText">${esc(d[names[def]])}</textarea>
      <div class="actions" style="margin-top:8px"><button type="button" class="primary" id="copyDraft">Copy draft</button></div>`);
    $$("#segDraft button").forEach((b) => (b.onclick = () => { $$("#segDraft button").forEach((x) => x.classList.toggle("on", x === b)); $("#draftText").value = d[names[+b.dataset.d]]; }));
    $("#copyDraft").onclick = async () => { await navigator.clipboard.writeText($("#draftText").value); $("#copyDraft").textContent = "Copied"; setTimeout(() => ($("#copyDraft").textContent = "Copy draft"), 1500); };
    if (isBizOwner(l.owner, l.owner_is_entity)) bizLookup(l.owner, l.mailing_address);
  }
  function openStorm(s) {
    const near = S.leads.filter((l) => l.storm_id === s.id).sort((a, b) => b.score - a.score);
    openDrawer(`<div class="chips" style="margin-bottom:8px"><span class="kind ${s.kind}">${esc(s.label)}</span></div>
      <h2 style="font-size:20px">${esc(s.location)}</h2><p class="muted" style="margin:2px 0 12px">${esc(s.county)} County · ${fmtDT(s.time)}</p>
      ${kv([["Report type", esc(s.type)], ["Magnitude", s.magnitude ? `${s.magnitude} ${s.unit}` : "–"], ["Remark", esc(s.remark || "–")], ["Reported by", esc(s.reported_by)], ["NWS office", esc(s.nws_office)], ["Nearest service town", `${esc(s.nearest_town)} (${s.town_distance_mi} mi)`], ["Distance from HQ", s.miles_from_hq + " mi"], ["Lead radius", s.radius_mi + " mi"], ["Source", `<a href="${esc(s.source_url)}" target="_blank" rel="noopener">${esc(s.source)}</a>`]])}
      <h3>Properties in the damage radius (${near.length})</h3>
      <ol class="toplist">${near.slice(0, 25).map((l) => `<li data-lead="${esc(l.id)}"><span class="badge tier-${l.tier}">${l.score}</span><div class="main"><div class="t1">${esc(l.address || l.parcel_id)}</div><div class="t2">${esc(l.property_type)} · ${l.distance_to_report_mi} mi · built ${l.year_built || "?"}</div></div></li>`).join("") || "<li class='empty'>This report wasn't used for property matching. It's older than the lead window, or it's a duplicate of a nearby report.</li>"}</ol>`);
    $$("#drawerBody [data-lead]").forEach((li) => (li.onclick = () => openLead(S.leads.find((l) => l.id === li.dataset.lead))));
  }
  function openWarning(w) {
    if (!w) return;
    const reps = S.storms.filter((s) => w.report_ids.includes(s.id));
    const near = S.leads.filter((l) => l.storm_id === w.id).sort((a, b) => b.score - a.score);
    openDrawer(`<div class="chips" style="margin-bottom:8px"><span class="kind ${w.kind}">${esc(w.type)}</span> <span class="chip">${w.confirmed ? "Confirmed by reports" : w.severity ? "No storm report filed" : "Advisory (context only)"}</span></div>
      <h2 style="font-size:20px">${esc(w.label)}</h2><p class="muted" style="margin:2px 0 12px">${fmtDT(w.issue)} – ${fmtDT(w.expire)} · NWS ${esc(w.wfo)}</p>
      ${w.geometry && map ? `<div class="actions" style="margin-bottom:12px"><button type="button" id="showWarn">Show on map</button></div>` : ""}
      ${kv([["Scope", esc(w.scope)], ["Hail tag", w.hailtag ? w.hailtag + '"' : "–"], ["Wind tag", w.windtag ? w.windtag + " mph" : "–"], ["Tornado tag", esc(w.tornadotag || "–")], ["Damage tag", esc(w.damagetag || "–")], ["Threat basis", esc(w.threat || "–")], ["Counties", esc(w.counties.join(", "))], ["Service towns", esc(w.towns.join(", "))], ["Source", `<a href="${esc(w.source_url)}" target="_blank" rel="noopener">${esc(w.source)}</a>`]])}
      <h3>What this means</h3><p class="small">${w.confirmed ? "Storm reports were filed inside this warning, so its properties already appear as confirmed-report leads." : w.severity ? "The NWS warned this area, but nobody filed a damage report. That's common in rural areas and at night. Properties in the warned service towns are listed below as lower-scored warning-only leads: worth a mailer or canvass, but inspect before assuming damage." : "Advisories mark winds below damaging thresholds. They're shown for context and don't generate leads."}</p>
      ${reps.length ? `<h3>Storm reports inside (${reps.length})</h3><ol class="toplist">${reps.map((s) => `<li data-storm="${esc(s.id)}"><span class="kind ${s.kind}"></span><div class="main"><div class="t1">${esc(s.label)} · ${esc(s.location)}</div><div class="t2">${fmtDT(s.time)}</div></div></li>`).join("")}</ol>` : ""}
      ${near.length ? `<h3>Warning-only leads (${near.length})</h3><ol class="toplist">${near.slice(0, 25).map((l) => `<li data-lead="${esc(l.id)}"><span class="badge tier-${l.tier}">${l.score}</span><div class="main"><div class="t1">${esc(l.address || l.parcel_id)}, ${esc(l.city)}</div><div class="t2">${esc(l.property_type)} · built ${l.year_built || "?"}</div></div></li>`).join("")}</ol>` : ""}`);
    $$("#drawerBody [data-lead]").forEach((li) => (li.onclick = () => openLead(S.leads.find((l) => l.id === li.dataset.lead))));
    $$("#drawerBody [data-storm]").forEach((li) => (li.onclick = () => openStorm(S.storms.find((s) => s.id === li.dataset.storm))));
    const b = $("#showWarn"); if (b) b.onclick = () => {
      closeDrawer(); goTab("overview");
      layers.focus.clearLayers();
      const poly = L.polygon(w.geometry.map((r) => r.map(([lo, la]) => [la, lo])), { color: css("--ink"), weight: 2.5, dashArray: "6 4", fillOpacity: .12 })
        .bindPopup(`<b>${esc(w.label)}</b><br>${fmtDT(w.issue)}<br>${w.confirmed ? "Confirmed by storm reports" : "No storm report filed"}`).addTo(layers.focus);
      $("#map").scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => { map.invalidateSize(); map.fitBounds(poly.getBounds(), { padding: [30, 30] }); poly.openPopup(); }, 150);
    };
  }
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-warn]"); if (b) openWarning(S.warnings.find((w) => w.id === b.dataset.warn)); });
  function openPermit(p) {
    openDrawer(`<div class="chips" style="margin-bottom:8px">${tierBadge(p.tier, p.score)} <span class="chip">${esc(p.lead_type)}</span></div>
      <h2 style="font-size:20px">${esc(p.address)}</h2><p class="muted" style="margin:2px 0 12px">${esc(p.city)}, NC ${esc(p.zip)} · Permit ${esc(p.id)}</p>
      ${p.maps_url ? `<div class="actions" style="margin-bottom:12px"><a href="${esc(p.maps_url)}" target="_blank" rel="noopener"><button type="button">Open in Google Maps</button></a></div>` : ""}
      <h3>Why this score</h3><ul class="reasons">${(p.score_reasons || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      <h3>Permit</h3>${kv([["Issued", fmtDate(p.date) + ` (${p.days_ago} days ago)`], ["Work", esc(p.description)], ["Class", esc(p.property_type) + " · " + esc(p.work_class || "")], ["Status", esc(p.status)], ["Est. cost", money(p.est_project_cost)], ["Stories / sq ft", [p.stories, p.sqft].filter(Boolean).join(" / ") || "–"]])}
      <h3>Owner</h3>${kv([["Owner", esc(p.owner)], ["Owner mailing", esc(p.owner_mailing || "–")], ["Business phone", bizSlot(p.owner, p.owner_is_entity)]])}
      <h3>Contractor on the permit</h3>${kv([["Company", esc(p.contractor || "None listed")], ["Phone", esc(p.contractor_phone || "–")], ["Email", esc(p.contractor_email || "–")]])}
      <h3>How to use it</h3><ul class="reasons">
        ${p.property_type === "Commercial" ? "<li>Commercial owner with active exterior work. Offer a roof assessment or a maintenance agreement.</li>" : ""}
        ${p.contractor ? "<li>Competitor job: track where they're winning, and market to the neighbors.</li>" : "<li>No contractor listed (owner-permitted). Possible opening for a pro bid.</li>"}
        <li>Neighbor campaign: houses on the same street are often the same age with similar roofs.</li></ul>
      <h3>Source</h3>${kv([["Data", `<a href="${esc(p.source_url)}" target="_blank" rel="noopener">${esc(p.source)}</a>`]])}`);
    if (isBizOwner(p.owner, p.owner_is_entity)) bizLookup(p.owner, p.owner_mailing);
  }

  /* ---------------- CSV ---------------- */
  function csv(rows, cols, name) {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const out = [cols.map((c) => q(c[0])).join(",")].concat(rows.map((r) => cols.map((c) => q(typeof c[1] === "function" ? c[1](r) : r[c[1]])).join(","))).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([out], { type: "text/csv" })); a.download = name; a.click();
  }
  $("#exportLeads").onclick = () => csv(sortRows(filtLeads(), "leads", ["score", "desc"]), [["Score", "score"], ["Tier", "tier"], ["Storm date", "date"], ["Lead basis", "lead_basis"], ["Source", "source"], ["Storm", "storm_label"], ["Storm location", "storm_location"], ["Distance mi", "distance_to_report_mi"], ["Address", "address"], ["City", "city"], ["County", "county"], ["Property type", "property_type"], ["Land use", "land_use"], ["Year built", "year_built"], ["Value", "parcel_value"], ["Parcel ID", "parcel_id"], ["Owner", "owner"], ["Mailing address", "mailing_address"], ["Absentee", "absentee_owner"], ["Status", (r) => statusStore[r.id] || "New"], ["Lat", "lat"], ["Lon", "lon"], ["Map", "maps_url"], ["Why", (r) => r.score_reasons.join("; ")]], "alliance-storm-leads.csv");
  $("#exportWarnings").onclick = () => csv(filtWarnings(), [["Issued", "issue"], ["Expires", "expire"], ["Warning", "label"], ["Kind", "kind"], ["Scope", "scope"], ["Hail tag in", "hailtag"], ["Wind tag mph", "windtag"], ["Damage tag", "damagetag"], ["Towns", (r) => r.towns.join("; ")], ["Counties", (r) => r.counties.join("; ")], ["Confirmed", "confirmed"], ["Storm reports", "report_count"], ["Warning-only leads", "lead_count"], ["Source", "source_url"]], "alliance-nws-warnings.csv");
  $("#exportStorms").onclick = () => csv(filtStorms(), [["Time", "time"], ["Type", "label"], ["Location", "location"], ["County", "county"], ["Nearest town", "nearest_town"], ["Miles from HQ", "miles_from_hq"], ["Remark", "remark"], ["Reported by", "reported_by"], ["Lat", "lat"], ["Lon", "lon"], ["Source", "source_url"]], "alliance-storm-reports.csv");
  $("#exportPermits").onclick = () => csv(filtPermits(), [["Score", "score"], ["Tier", "tier"], ["Issued", "date"], ["Permit", "id"], ["Type", "property_type"], ["Work", "description"], ["Est cost", "est_project_cost"], ["Address", "address"], ["City", "city"], ["Owner", "owner"], ["Owner mailing", "owner_mailing"], ["Contractor", "contractor"], ["Contractor phone", "contractor_phone"], ["Contractor email", "contractor_email"], ["Source", "source"]], "alliance-permit-intel.csv");

  /* ---------------- static tabs ---------------- */
  function renderClient() {
    const b = S.biz;
    $("#client").innerHTML = `
      <div class="card"><div class="card-head"><h2>${esc(b.name)}</h2><a href="${esc(b.website)}" target="_blank" rel="noopener">allianceroofing.org</a></div>
        <p>${esc(b.about)}</p>
        ${kv([["Phone", esc(b.phone)], ["Email", esc(b.email)], ["Address", esc(b.address)], ["Hours", Object.entries(b.hours).map(([k, v]) => `${k}: ${v}`).join("<br>")], ["Google rating", `${b.google_rating.stars} / 5 (${b.google_rating.reviews} reviews)`], ["Facebook", `<a href="${esc(b.facebook)}" target="_blank" rel="noopener">allianceroofinginc</a>`], ["Data scraped", `${esc(b.scraped_at)}, ${esc(b.scrape_scope)}`]])}
        <h3>Credentials</h3><ul class="clean">${b.credentials.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
        <h3>Offers used in outreach drafts</h3><ul class="clean">${b.offers.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div>
      <div class="card"><h2>Services</h2>
        <h3>Residential (${b.services.residential.length})</h3><div class="chips">${b.services.residential.map((s) => `<span class="chip">${esc(s)}</span>`).join("")}</div>
        <h3>Commercial (${b.services.commercial.length})</h3><div class="chips">${b.services.commercial.map((s) => `<span class="chip">${esc(s)}</span>`).join("")}</div>
        <h3>Service area (${b.service_area.length} towns)</h3><div class="chips">${b.service_area.map((s) => `<span class="chip">${esc(s)}</span>`).join("")}</div>
        <h3>Recent blog posts</h3><ul class="clean">${b.recent_posts.map((p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a> <span class="muted small">${esc(p.date)}</span></li>`).join("")}</ul>
        <h3>Website observations</h3><ul class="clean">${b.site_observations.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>`;
  }
  function renderMethod() {
    const m = S.meta;
    $("#method").innerHTML = `
      <div class="card"><h2>Data sources</h2>
        <ul class="clean">${m.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>: ${esc(s.use)}</li>`).join("")}</ul>
        <h3>Data snapshot</h3><p>This dashboard is a fixed snapshot of 30 days of public records. It doesn't refresh, automatically or on demand.</p>
        ${kv([["Covers", fmtDate(m.window.from + "T12:00") + " – " + fmtDate(m.window.to + "T12:00")], ["Built", fmtDT(m.generated_at)], ["Records", `${m.counts.storms} storms · ${m.counts.property_leads.toLocaleString()} property leads · ${m.counts.permits} permits`], ["Owner names", m.mode === "masked owners" || m.mode === "public" ? "Homeowner names and mailing addresses masked. Business owners shown." : "Owner of record shown for every property (county tax records)."]])}
        <h3>Next connectors (planned)</h3><ul class="clean"><li>City of Wilson and Wilson County permits (the portal has no open-data API yet, so this needs a records request or a scraper)</li><li>Rocky Mount, Greenville and Goldsboro permit portals</li><li>NOAA MRMS radar hail-size swaths, for street-level hail paths</li><li>Licensed skip-trace for homeowner phone numbers, opt-in and DNC-scrubbed</li></ul></div>
      <div class="card"><h2>Lead scoring (0–100)</h2>
        <ul class="clean">
          <li><b>Storm severity:</b> tornado 40 · hail ≥2″ 40, ≥1.75″ 35, ≥1.25″ 30, ≥1″ 25 · gust ≥70 mph 30, ≥58 mph 20 · wind damage 25</li>
          <li><b>Distance to report:</b> ≤0.25 mi +15 · ≤0.5 mi +10 · ≤1 mi +5</li>
          <li><b>Recency:</b> ≤3 days +20 · ≤14 +15 · ≤30 +10 · ≤90 +5</li>
          <li><b>Roof age (year built):</b> 30+ yrs +15 · 20+ +12 · 14+ +6</li>
          <li><b>Long-term owner</b> (15+ yrs since sale) +3 · <b>value ≥ $300k</b> +5 · <b>absentee owner</b> +2</li>
        </ul>
        <p><b>Permit leads</b> score commercial vs residential, roof vs other exterior work, project cost and recency. <b>A permit with a contractor already on it is capped at 40 (Cool)</b>: the job is taken, but the row stays for competitor and neighbor intel. Owner-permitted jobs keep their full score.</p>
        ${kv([["Hot", "70+. Call, knock or mail within 48 hours."], ["Warm", "50–69. Include in a neighborhood mailer and canvass."], ["Cool", "Under 50. Nurture: seasonal inspection offer."]])}
        <h3>Warning-only leads</h3><p>When the NWS issues a warning (severe thunderstorm, tornado, high/extreme wind, tropical storm, hurricane, ice storm) and <b>no storm report</b> lands inside it, the 40 best roof prospects within 1 mi of each warned service town become leads. Their severity is lower than a confirmed report: tornado/extreme wind/hurricane 25, severe t-storm 12–22 depending on hail/wind tags, high wind/tropical 15, ice 12, plus 5 for a "considerable" or "destructive" damage tag. They get no distance bonus. Wind advisories are shown for context only.</p>
        <h3>Damage radius used</h3><p>Hail ≥1.75″: 1.5 mi · hail ≥1″: 1 mi · tornado: 1 mi · gusts: 0.75 mi · wind damage: 0.5 mi. Each report is capped at the 60 nearest structures.</p>
        <h3>Compliance notes</h3><ul class="clean"><li>All inputs are public records. No homeowner phone numbers or emails are collected.</li><li>Business phone numbers for company-owned properties come from Google Maps listings, looked up live when a lead is opened and not stored. A name-only match is flagged, so confirm the company before calling.</li><li>Before cold calling, scrub numbers against the National and NC Do-Not-Call registries, and follow local door-to-door solicitation rules.</li><li>Scores show where to look first. They don't confirm damage. Inspect before quoting.</li></ul></div>`;
  }

  /* ---------------- render ---------------- */
  function renderAll() {
    const leads = filtLeads(), storms = filtStorms(), permits = filtPermits(), warnings = filtWarnings();
    renderOverview(leads, storms, permits, warnings);
    renderMap(leads, storms, warnings);
    $("#warnCount").textContent = `(${warnings.length.toLocaleString()})`;
    renderTable($("#warnTable"), $("#warnPager"), "warnings", WARN_COLS, warnings, ["issue", "desc"], openWarning);
    $("#leadCount").textContent = `(${leads.length.toLocaleString()})`;
    $("#stormCount").textContent = `(${storms.length.toLocaleString()})`;
    $("#permitCount").textContent = `(${permits.length.toLocaleString()})`;
    renderTable($("#leadTable"), $("#leadPager"), "leads", LEAD_COLS, leads, ["score", "desc"], openLead);
    renderTable($("#stormTable"), $("#stormPager"), "storms", STORM_COLS, storms, ["time", "desc"], openStorm);
    renderTable($("#permitTable"), $("#permitPager"), "permits", PERMIT_COLS, permits, ["score", "desc"], openPermit);
    const roof = permits.filter((p) => p.is_roof_work).length, com = permits.filter((p) => p.property_type === "Commercial").length;
    const ctr = {}; permits.forEach((p) => p.contractor && (ctr[p.contractor] = (ctr[p.contractor] || 0) + 1));
    const top = Object.entries(ctr).sort((a, b) => b[1] - a[1])[0];
    $("#permitKpis").innerHTML = kpi("Permits", permits.length) + kpi("Roof-specific", roof) + kpi("Commercial", com) + kpi("Most active contractor", top ? `<span style="font-size:15px">${esc(top[0])}</span>` : "–", top ? top[1] + " permits" : "");
  }

  /* ---------------- encrypted data + password gate ---------------- */
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  let bundleP;
  const getBundle = () => (bundleP ||= fetch("data/bundle.enc", { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error("bundle " + r.status); return r.json(); }));
  async function deriveKey(pw, enc) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64(enc.salt), iterations: enc.iter }, base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
  }
  async function decrypt(key, enc) {
    const gz = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(enc.iv) }, key, b64(enc.data));
    const txt = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    return JSON.parse(txt);
  }
  async function unlockWith(key, enc) {
    const d = await decrypt(key, enc);
    sessionStorage.setItem("slr-key", btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", key)))));
    document.body.classList.remove("locked");
    start(d);
  }
  async function gate() {
    let enc;
    try { enc = await getBundle(); } catch (e) { $("#gateErr").textContent = "Couldn't load the data bundle (" + e.message + ")."; return; }
    const saved = sessionStorage.getItem("slr-key");
    if (saved) {
      try { return await unlockWith(await crypto.subtle.importKey("raw", b64(saved), "AES-GCM", true, ["decrypt"]), enc); }
      catch { sessionStorage.removeItem("slr-key"); }
    }
    $("#gateForm").onsubmit = async (e) => {
      e.preventDefault();
      $("#gateBtn").disabled = true; $("#gateBtn").textContent = "Unlocking…"; $("#gateErr").textContent = "";
      try { await unlockWith(await deriveKey($("#gatePw").value, enc), enc); }
      catch { $("#gateErr").textContent = "Incorrect password."; $("#gatePw").select(); }
      finally { $("#gateBtn").disabled = false; $("#gateBtn").textContent = "Unlock dashboard"; }
    };
  }

  function start(d) {
    ({ business: S.biz, meta: S.meta, leads: S.leads, storms: S.storms, permits: S.permits } = d);
    S.cfg = d.config || {};
    S.warnings = d.warnings || [];
    const lc = {}; S.leads.forEach((l) => (lc[l.storm_id] = (lc[l.storm_id] || 0) + 1)); S.storms.forEach((s) => (s.lead_count = lc[s.id] || 0));
    $("#updated").textContent = "Data: " + fmtDate(S.meta.window.from + "T12:00") + " – " + fmtDate(S.meta.window.to + "T12:00");
    const towns = [...new Set(S.leads.map((l) => l.nearest_service_town))].sort();
    $("#fTown").insertAdjacentHTML("beforeend", Object.keys(S.meta.towns).sort().map((t) => `<option${towns.includes(t) ? "" : " disabled"}>${esc(t)}</option>`).join(""));
    initMap(); renderClient(); renderMethod(); renderAll();
    const h = location.hash.slice(1); if (h && $(`#tab-${h}`)) goTab(h);
  }
  addEventListener("hashchange", () => { const h = location.hash.slice(1); if (h && $(`#tab-${h}`)) goTab(h); });
  gate();
})();
