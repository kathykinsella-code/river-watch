/* River Watch - rules engine (The Flood Plan v2026/27).
   Code computes; the AI only explains. Pure functions, no network, so it can be tested in Node. */
(function (root) {
  "use strict";

  // Met Éireann region codes (FIPS 10-4 style "EIxx") -> county. "EI0" = all of Ireland.
  const COUNTY_CODES = {
    EI01: "Carlow", EI02: "Cavan", EI03: "Clare", EI04: "Cork", EI06: "Donegal", EI07: "Dublin",
    EI10: "Galway", EI11: "Kerry", EI12: "Kildare", EI13: "Kilkenny", EI14: "Leitrim", EI15: "Laois",
    EI16: "Limerick", EI18: "Longford", EI19: "Louth", EI20: "Mayo", EI21: "Meath", EI22: "Monaghan",
    EI23: "Offaly", EI24: "Roscommon", EI25: "Sligo", EI26: "Tipperary", EI27: "Waterford",
    EI29: "Westmeath", EI30: "Wexford", EI31: "Wicklow",
  };

  // Flood Plan rule 6
  const CREWS = {
    "Clonmel crew": { base: "Clonmel", area: ["Clonmel", "Fermoy", "Enniscorthy"], cap: 2 },
    "Mallow crew": { base: "Mallow", area: ["Mallow", "Fermoy", "Bandon"], cap: 2 },
    "Athlone crew": { base: "Athlone", area: ["Athlone", "Carrick-on-Shannon", "Ennis"], cap: 2 },
  };

  const LEVELS = ["Normal", "Standby", "Barriers"];
  const norm = (s) => String(s || "").trim().toLowerCase();

  /* ---------- CSV (handles quoted fields with commas/colons) ---------- */
  function parseCSV(text) {
    const rows = [];
    let row = [], field = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') q = false;
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); field = "";
        if (row.some((x) => x !== "")) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((x) => x !== "")) rows.push(row);
    if (!rows.length) return [];
    const head = rows.shift().map((h) => norm(h));
    return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
  }

  /* ---------- Notes (Flood Plan rules 4, 6, 7: "read the notes column") ---------- */
  function readNotes(row) {
    const note = row.notes || "";
    const out = { extraCounties: [], barrierBlocked: false, crewRestriction: null, crewUnavailable: null, understood: [] };
    const span = note.match(/spans\s+([A-Za-z]+)\s+and\s+([A-Za-z]+)/i);
    if (span) {
      for (const c of [span[1], span[2]]) if (norm(c) !== norm(row.county)) out.extraCounties.push(cap(c));
      out.understood.push("second county for warnings: " + out.extraCounties.join(", "));
    }
    if (/barrier set[^.;]*(on loan|unavailable|damaged|in repair|out of service|not available)/i.test(note)) {
      out.barrierBlocked = true;
      out.understood.push("barrier set not available tonight");
    }
    const only = note.match(/([A-Za-z-]+) crew can (?:only )?work in ([A-Za-z-]+)(?: only)?/i);
    if (only && /only/i.test(note)) {
      out.crewRestriction = { crew: cap(only[1]) + " crew", town: cap(only[2]) };
      out.understood.push(`${out.crewRestriction.crew} restricted to ${out.crewRestriction.town} tonight`);
    } else {
      const un = note.match(/([A-Za-z-]+) crew[^.;]*(unavailable|off duty|cannot work|stood down)/i);
      if (un) { out.crewUnavailable = cap(un[1]) + " crew"; out.understood.push(out.crewUnavailable + " unavailable tonight"); }
    }
    if (/^\s*normal service\s*$/i.test(note)) out.understood.push("normal service");
    out.unparsed = note && out.understood.length === 0 ? note : "";
    return out;
  }
  function cap(s) { return s.split("-").map((w) => (w.length > 2 || w === s ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join("-"); }

  /* ---------- Warnings (rule 4) ---------- */
  function warningColour(w) {
    const t = norm(w.level || w.colour || w.color || "");
    if (/red/.test(t)) return "red";
    if (/orange/.test(t)) return "orange";
    if (/yellow/.test(t)) return "yellow";
    const sev = norm(w.severity);
    return sev === "extreme" ? "red" : sev === "severe" ? "orange" : sev === "moderate" ? "yellow" : "unknown";
  }
  function warningCounties(w) {
    const set = new Set();
    for (const r of [].concat(w.regions || w.areas || [])) {
      const code = String(r).toUpperCase().trim();
      if (code === "EI0" || code === "EI00") Object.values(COUNTY_CODES).forEach((c) => set.add(c));
      else if (COUNTY_CODES[code]) set.add(COUNTY_CODES[code]);
    }
    // Fallback: county names in the text (covers feeds that name counties instead of codes)
    const text = [w.headline, w.description, w.areaDesc, w.regionsText].filter(Boolean).join(" ");
    for (const c of Object.values(COUNTY_CODES)) if (new RegExp("\\b" + c + "\\b", "i").test(text)) set.add(c);
    if (/\b(all counties|ireland nationally|whole country|nationwide)\b/i.test(text)) Object.values(COUNTY_CODES).forEach((c) => set.add(c));
    return [...set];
  }
  function isRain(w) { return /rain/i.test([w.type, w.headline, w.event].filter(Boolean).join(" ")); }

  /** live warnings relevant to a set of counties, in force at any time in [now, now+48h] */
  function warningsFor(counties, warnings, now) {
    const end = new Date(now.getTime() + 48 * 3600e3);
    const hits = [];
    for (const w of warnings || []) {
      const onset = new Date(w.onset || w.effective || w.issued || now);
      const expiry = new Date(w.expiry || w.expires || end);
      if (!(onset <= end && expiry >= now)) continue;
      const wc = warningCounties(w);
      const match = counties.filter((c) => wc.includes(c));
      if (!match.length) continue;
      hits.push({ colour: warningColour(w), rain: isRain(w), type: w.type || "", counties: match,
        onset: onset.toISOString(), expiry: expiry.toISOString(), headline: w.headline || "", source: "Met Éireann" });
    }
    return hits;
  }

  /* ---------- Percentile helper (for the second-way check in the browser console) ---------- */
  function percentile(values, p) {
    const v = values.filter((x) => x != null).slice().sort((a, b) => a - b);
    const k = (v.length - 1) * p / 100, f = Math.floor(k), c = Math.min(f + 1, v.length - 1);
    return v[f] + (v[c] - v[f]) * (k - f);
  }

  /* ---------- The plan (rules 2-7) ---------- */
  /**
   * inputs: { sheet: [rows], forecasts: {town: {dates:[], flows:[], cell:{lat,lon}}}, history: {town: {p95,p99,...}},
   *           warnings: [met objects], now: Date, overrides?: {town: {flow?, warning?}} }  (overrides = AI what-if only)
   */
  function buildPlan(inp) {
    const now = inp.now || new Date();
    const whatIf = inp.overrides || {};
    const towns = [];
    const crews = JSON.parse(JSON.stringify(CREWS));
    const notesByTown = {};

    for (const row of inp.sheet) {
      if (!row.town) continue;
      const name = row.town.trim();
      const h = inp.history[name];
      const fc = inp.forecasts[name];
      const notes = readNotes(row);
      notesByTown[name] = notes;
      const t = { town: name, county: row.county, river: row.river, notes: row.notes || "", notesRead: notes.understood,
        unparsedNote: notes.unparsed, resources: { pumps: +row.pumps || 0, sandbags: +row.sandbags || 0, staff_on_call: +row.staff_on_call || 0, barrier_sets: +row.barrier_sets || 0 },
        rehearsal: [], whatIf: [], working: [] };

      if (!h) { t.error = "No stored history thresholds for this town"; towns.push(t); continue; }
      t.p95 = h.p95_m3s; t.p99 = h.p99_m3s; t.cell = { lat: h.cell_lat, lon: h.cell_lon };

      // Rule 2: forecast peak = max daily flow, today + next two days
      if (fc && fc.flows && fc.flows.length) {
        const vals = fc.flows.slice(0, 3);
        t.forecastDays = fc.dates.slice(0, 3).map((d, i) => ({ date: d, flow: vals[i] }));
        t.forecastPeak = Math.max(...vals.filter((x) => x != null));
        const i = vals.indexOf(t.forecastPeak);
        t.forecastPeakDate = fc.dates[i];
      }
      t.peak = t.forecastPeak; t.peakSource = "forecast (Open-Meteo Flood API / GloFAS)";

      // Rule 5: rehearsal values from the Sheet
      const fo = String(row.flow_override_m3s || "").replace(",", ".").trim();
      if (fo !== "" && !isNaN(+fo)) { t.peak = +fo; t.peakSource = "REHEARSAL VALUE flow_override_m3s (Sheet)"; t.rehearsal.push(`flow_override_m3s = ${fo} m³/s used in place of forecast peak`); }
      // AI what-if (not saved anywhere)
      if (whatIf[name] && whatIf[name].flow != null) {
        // a what-if flow replaces any rehearsal flow, so drop that rehearsal line to keep the working honest
        t.rehearsal = t.rehearsal.filter((r) => !r.startsWith("flow_override_m3s"));
        t.peak = +whatIf[name].flow; t.peakSource = "WHAT-IF value (question)";
        t.whatIf.push(`flow set to ${t.peak} m³/s for this what-if` + (fo !== "" ? ` (replaces Sheet rehearsal flow ${fo} m³/s)` : ""));
      }

      if (t.peak == null || isNaN(t.peak)) { t.error = "No forecast available"; towns.push(t); continue; }

      // Rule 3: base level
      t.baseLevel = t.peak >= t.p99 ? "Barriers" : t.peak >= t.p95 ? "Standby" : "Normal";
      t.exceedP99pct = ((t.peak - t.p99) / t.p99) * 100;
      t.working.push(`Peak ${t.peak.toFixed(1)} m³/s vs P95 ${t.p95} / P99 ${t.p99} → ${t.baseLevel}`);

      // Rule 4: warnings for the town's county + second county from notes
      t.counties = [row.county, ...notes.extraCounties].filter(Boolean).map(cap);
      const live = warningsFor(t.counties, inp.warnings, now).filter((w) => w.rain);
      const wo = norm(row.warning_override);
      if (wo === "orange" || wo === "red") { live.push({ colour: wo, rain: true, counties: t.counties, source: "REHEARSAL VALUE warning_override (Sheet)" }); t.rehearsal.push(`warning_override = ${wo} treated as a live ${wo} rain warning`); }
      if (whatIf[name] && /orange|red/i.test(whatIf[name].warning || "")) { live.push({ colour: norm(whatIf[name].warning), rain: true, counties: t.counties, source: "WHAT-IF warning (question)" }); t.whatIf.push(`${whatIf[name].warning} warning added for this what-if`); }
      t.warnings = live;
      const raising = live.find((w) => w.colour === "orange" || w.colour === "red");
      t.level = t.baseLevel;
      if (raising) {
        t.level = LEVELS[Math.min(2, LEVELS.indexOf(t.baseLevel) + 1)];
        t.working.push(`${raising.colour} rain warning (${raising.source}) for ${raising.counties.join("/")} → raised one level to ${t.level}`);
      } else if (live.some((w) => w.colour === "yellow")) {
        t.working.push("Yellow rain warning in force: mentioned, changes nothing");
      }

      // Rule 7: barrier set availability (Sheet value + notes)
      t.barrierAvailable = t.resources.barrier_sets > 0 && !notes.barrierBlocked;
      towns.push(t);
    }

    // Crew restrictions from notes (rule 6 + notes)
    for (const n of Object.values(notesByTown)) {
      if (n.crewRestriction && crews[n.crewRestriction.crew]) crews[n.crewRestriction.crew].area = [n.crewRestriction.town];
      if (n.crewUnavailable && crews[n.crewUnavailable]) crews[n.crewUnavailable].cap = 0;
    }

    // Rule 6: crew allocation for towns at Barriers that can have barriers
    const barrierTowns = towns.filter((t) => t.level === "Barriers");
    const eligible = barrierTowns.filter((t) => t.barrierAvailable)
      .sort((a, b) => b.exceedP99pct - a.exceedP99pct || b.peak - a.peak);
    const accepted = [];
    let assignment = {};
    for (const t of eligible) {
      const trial = assign([...accepted, t], crews);
      if (trial) { accepted.push(t); assignment = trial; } else t.noCrew = true;
    }
    eligible.forEach((t, i) => (t.rank = i + 1));

    for (const t of towns) {
      if (t.error) { t.recommendation = "CHECK MANUALLY: " + t.error; continue; }
      if (t.level === "Normal") t.recommendation = "Normal";
      else if (t.level === "Standby") t.recommendation = "Standby: confirm staff on call, check pumps, stage sandbags";
      else if (!t.barrierAvailable) { t.recommendation = "Barriers needed but NO BARRIER SET (rule 7): every Standby measure + FLAG TO AREA MANAGER"; t.flagAreaManager = true; }
      else if (t.noCrew) { t.recommendation = "Barriers needed but NO CREW PLACE (rule 6): every Standby measure + FLAG TO AREA MANAGER"; t.flagAreaManager = true; }
      else { t.crew = assignment[t.town]; t.recommendation = `Barriers: erect before 18:00 – ${t.crew}`; }
    }

    const crewPlan = Object.fromEntries(Object.entries(crews).map(([c, v]) => [c, { area: v.area, capacity: v.cap, towns: towns.filter((t) => t.crew === c).map((t) => t.town) }]));
    return { generated: now.toISOString(), towns, crews: crewPlan,
      usesRehearsal: towns.some((t) => t.rehearsal.length), usesWhatIf: towns.some((t) => t.whatIf.length) };
  }

  /** backtracking: can every town in list get a crew within area and capacity? returns {town: crew} or null */
  function assign(list, crews) {
    const load = Object.fromEntries(Object.keys(crews).map((c) => [c, 0]));
    const res = {};
    const order = list.slice().sort((a, b) => options(a).length - options(b).length);
    function options(t) {
      const o = Object.keys(crews).filter((c) => crews[c].cap > 0 && crews[c].area.includes(t.town));
      return o.sort((x, y) => (crews[y].base === t.town) - (crews[x].base === t.town)); // prefer home crew
    }
    function go(i) {
      if (i === order.length) return true;
      for (const c of options(order[i])) {
        if (load[c] < crews[c].cap) {
          load[c]++; res[order[i].town] = c;
          if (go(i + 1)) return true;
          load[c]--; delete res[order[i].town];
        }
      }
      return false;
    }
    return go(0) ? res : null;
  }

  /* ---------- Rule 8: Area Manager ---------- */
  function areaManager(historyRows) {
    const rows = historyRows.slice().sort((a, b) => b.events_total - a.events_total);
    const top = rows.filter((r) => r.events_total === rows[0].events_total);
    return {
      method: "Events = runs of consecutive days at or above the town's own P99 (2016-2025), counted in winters 1 Oct-31 Mar, 2016/17 to 2024/25. First four = 2016/17-2019/20; last four = 2021/22-2024/25 (2020/21 is the middle winter, in the total only).",
      ranking: rows.map((r) => ({ town: r.town, events: r.events_total, first4: r.events_first4, last4: r.events_last4, eventDays: r.event_days_total, byWinter: r.events_by_winter })),
      top: top.map((r) => ({ town: r.town, events: r.events_total, first4: r.events_first4, last4: r.events_last4, trend: r.events_last4 > r.events_first4 ? "more in last four winters" : r.events_last4 < r.events_first4 ? "fewer in last four winters" : "same" })),
      limits: ["Counts events, not damage or properties affected", "Does not show how long each event lasted (a slow river such as the Shannon has few, long events)", "Does not know what defences are already in place", "Each town's P99 is relative to its own river, so a count is not a measure of absolute flood size", "Flows are modelled (GloFAS), not gauged"],
    };
  }

  const api = { parseCSV, readNotes, warningsFor, warningCounties, buildPlan, areaManager, percentile, COUNTY_CODES, CREWS };
  if (typeof module !== "undefined") module.exports = api; else root.RiverEngine = api;
})(this);
