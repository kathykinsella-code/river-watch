"""River Watch - build the stored history summary (run once, offline).

Source: Open-Meteo Flood API (GloFAS v4 reanalysis), CC BY 4.0
        https://flood-api.open-meteo.com/v1/flood
Period: 1 Jan 2016 - 31 Dec 2025 (10 full years) for P95 / P99.
Events: Flood Plan rule 8 - a run of consecutive days at or above the town's
        P99, in winters 1 Oct - 31 Mar, 2016/17 to 2024/25.
Percentiles: linear interpolation (same as Excel PERCENTILE.INC / numpy default).
Output: history_summary.json (loaded by index.html) and history_summary.csv.
"""
import csv, json, time, urllib.request
from datetime import date

# Grid cells chosen in the river check (see Task 1): request point -> GloFAS cell
TOWNS = {
    "Clonmel":            (52.375, -7.725),   # Suir - town cell
    "Fermoy":             (52.125, -8.325),   # Blackwater - town cell is a stream (0.3); main stem just upstream
    "Mallow":             (52.125, -8.625),   # Blackwater - town cell
    "Bandon":             (51.725, -8.775),   # Bandon - town cell is a stream (0.3); main stem just upstream
    "Enniscorthy":        (52.525, -6.575),   # Slaney - town cell
    "Ennis":              (52.825, -9.025),   # Fergus - town cell is a tributary (3.0); Fergus main stem to the west
    "Athlone":            (53.425, -7.975),   # Shannon - town cell is a stream (0.8); Shannon to the west
    "Carrick-on-Shannon": (53.925, -8.075),   # Shannon - town cell
}
START, END = "2016-01-01", "2025-12-31"


def percentile(values, p):
    v = sorted(values)
    k = (len(v) - 1) * p / 100.0
    f = int(k)
    c = min(f + 1, len(v) - 1)
    return v[f] + (v[c] - v[f]) * (k - f)


def winter_of(d):
    """Return '2016/17' style label if d is in 1 Oct - 31 Mar, else None."""
    if d.month >= 10:
        return f"{d.year}/{str(d.year + 1)[2:]}"
    if d.month <= 3:
        return f"{d.year - 1}/{str(d.year)[2:]}"
    return None


WINTERS = [f"{y}/{str(y + 1)[2:]}" for y in range(2016, 2025)]  # 2016/17 .. 2024/25


def fetch(lat, lon):
    url = (f"https://flood-api.open-meteo.com/v1/flood?latitude={lat}&longitude={lon}"
           f"&daily=river_discharge&start_date={START}&end_date={END}")
    for attempt in range(5):
        try:
            return json.load(urllib.request.urlopen(url, timeout=120))
        except Exception as e:  # 429 rate limit -> wait and retry
            print("  retry", attempt + 1, e)
            time.sleep(70)
    raise RuntimeError("fetch failed")


rows = []
for town, cell in TOWNS.items():
    if cell is None:
        continue
    print(town, flush=True)
    d = fetch(*cell)
    days = [(date.fromisoformat(t), q) for t, q in zip(d["daily"]["time"], d["daily"]["river_discharge"]) if q is not None]
    flows = [q for _, q in days]
    p95, p99 = percentile(flows, 95), percentile(flows, 99)

    events = {w: 0 for w in WINTERS}
    event_days = {w: 0 for w in WINTERS}
    prev_above = False
    for dt, q in days:
        w = winter_of(dt)
        above = w in events and q >= p99
        if above:
            event_days[w] += 1
            if not prev_above:
                events[w] += 1
        prev_above = above

    first4 = sum(events[w] for w in WINTERS[:4])   # 2016/17 - 2019/20
    last4 = sum(events[w] for w in WINTERS[-4:])   # 2021/22 - 2024/25
    rows.append({
        "town": town, "cell_lat": d["latitude"], "cell_lon": d["longitude"],
        "period": f"{START} to {END}", "n_days": len(flows),
        "mean_m3s": round(sum(flows) / len(flows), 2),
        "p95_m3s": round(p95, 2), "p99_m3s": round(p99, 2), "max_m3s": round(max(flows), 2),
        "events_total": sum(events.values()), "events_first4": first4, "events_last4": last4,
        "event_days_total": sum(event_days.values()),
        "events_by_winter": events,
    })
    time.sleep(15)

with open("history_summary.json", "w", encoding="utf-8") as f:
    json.dump({"source": "Open-Meteo Flood API (GloFAS v4), CC BY 4.0", "built": date.today().isoformat(),
               "towns": rows}, f, indent=1)

with open("history_summary.csv", "w", newline="", encoding="utf-8") as f:
    flat = [{k: v for k, v in r.items() if k != "events_by_winter"} | {f"ev_{w}": r["events_by_winter"][w] for w in WINTERS} for r in rows]
    wr = csv.DictWriter(f, fieldnames=list(flat[0].keys()))
    wr.writeheader()
    wr.writerows(flat)

for r in rows:
    print(r["town"], r["mean_m3s"], r["p95_m3s"], r["p99_m3s"], r["events_total"], r["events_first4"], r["events_last4"])
