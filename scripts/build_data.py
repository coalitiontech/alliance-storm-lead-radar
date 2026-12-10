#!/usr/bin/env python3
"""
Storm Lead Radar - data builder for Alliance Roofing (Wilson, NC).

Pulls ONLY public records and writes the JSON files the dashboard reads:

  1. NOAA / NWS Local Storm Reports (via Iowa Environmental Mesonet archive)
     - hail, tornado and damaging-wind reports from the Raleigh (RAH) and
       Newport/Morehead City (MHX) NWS offices, which cover every town on
       allianceroofing.org/areas-we-serve.
  2. NC OneMap statewide parcels (NC Center for Geographic Information & Analysis)
     - every structure within the damage radius of a qualifying storm report:
       site address, owner of record, mailing address, year built, value, use.
  3. City of Raleigh open-data building permits (issued, past 180 days)
     - roof / exterior / storm-repair permits: commercial leads + competitor intel.

Standard library only, so it runs anywhere (locally or in GitHub Actions).

  python3 scripts/build_data.py                 # owner names of record shown (public tax records)
  python3 scripts/build_data.py --mask-owners   # hide individual homeowners' names and mailing addresses
"""
import argparse, concurrent.futures as cf, datetime as dt, json, math, os, re, sys, time
import shutil, subprocess, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
UA = "StormLeadRadar/1.0 (public-records research)"

IEM_LSR = "https://mesonet.agron.iastate.edu/geojson/lsr.geojson"
IEM_SBW = "https://mesonet.agron.iastate.edu/geojson/sbw.geojson"            # storm-based warning polygons
IEM_UGC = "https://mesonet.agron.iastate.edu/json/vtec_events_byugc.py"      # zone/county warning history
PARCELS = "https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/0/query"
RALEIGH_PERMITS = ("https://services.arcgis.com/v400IkDOw1ad7Yad/ArcGIS/rest/services/"
                   "Building_Permits_Issued_Past_180_Days/FeatureServer/0/query")

# Towns listed on allianceroofing.org/areas-we-serve (lat, lon)
TOWNS = {
    "Wilson": (35.7212, -77.9155), "Ayden": (35.4727, -77.4155), "Bailey": (35.7799, -78.1147),
    "Black Creek": (35.6385, -77.9353), "Cary": (35.7915, -78.7811), "Castalia": (36.0835, -78.0583),
    "Clayton": (35.6507, -78.4564), "Dortches": (36.0157, -77.8572), "Elm City": (35.8085, -77.8622),
    "Farmville": (35.5954, -77.5853), "Fremont": (35.5443, -77.9739), "Garner": (35.7113, -78.6142),
    "Goldsboro": (35.3849, -77.9928), "Greenville": (35.6127, -77.3664), "Holly Springs": (35.6513, -78.8336),
    "Kenly": (35.5957, -78.1239), "Knightdale": (35.7877, -78.4806), "Lucama": (35.6449, -78.0089),
    "Macclesfield": (35.7507, -77.6727), "Middlesex": (35.7899, -78.2033), "Nashville": (35.9746, -77.9655),
    "Pikeville": (35.4971, -77.9833), "Pinetops": (35.7907, -77.6377), "Princeton": (35.4660, -78.1605),
    "Raleigh": (35.7796, -78.6382), "Red Oak": (36.0396, -77.9061), "Rocky Mount": (35.9382, -77.7905),
    "Saratoga": (35.6532, -77.7744), "Selma": (35.5366, -78.2844), "Sims": (35.7618, -78.0567),
    "Smithfield": (35.5085, -78.3394), "Spring Hope": (35.9449, -78.1111), "Stantonsburg": (35.6063, -77.8228),
    "Tarboro": (35.8968, -77.5358), "Wake Forest": (35.9799, -78.5097), "Wendell": (35.7810, -78.3697),
    "Winterville": (35.5288, -77.4011), "Zebulon": (35.8243, -78.3150),
}
TOWN_COUNTY = {
    "Wilson": "Wilson", "Black Creek": "Wilson", "Elm City": "Wilson", "Lucama": "Wilson", "Saratoga": "Wilson",
    "Sims": "Wilson", "Stantonsburg": "Wilson", "Ayden": "Pitt", "Farmville": "Pitt", "Greenville": "Pitt",
    "Winterville": "Pitt", "Bailey": "Nash", "Castalia": "Nash", "Dortches": "Nash", "Middlesex": "Nash",
    "Nashville": "Nash", "Red Oak": "Nash", "Rocky Mount": "Nash", "Spring Hope": "Nash", "Macclesfield": "Edgecombe",
    "Pinetops": "Edgecombe", "Tarboro": "Edgecombe", "Fremont": "Wayne", "Goldsboro": "Wayne", "Pikeville": "Wayne",
    "Clayton": "Johnston", "Kenly": "Johnston", "Princeton": "Johnston", "Selma": "Johnston", "Smithfield": "Johnston",
    "Cary": "Wake", "Garner": "Wake", "Holly Springs": "Wake", "Knightdale": "Wake", "Raleigh": "Wake",
    "Wake Forest": "Wake", "Wendell": "Wake", "Zebulon": "Wake",
}
# NWS public forecast zones for the counties Alliance serves (zone-based wind/tropical/ice products)
ZONES = {"NCZ027": "Nash", "NCZ028": "Edgecombe", "NCZ041": "Wake", "NCZ042": "Johnston", "NCZ043": "Wilson",
         "NCZ044": "Pitt", "NCZ078": "Wayne"}
HQ = (35.7298, -77.9358)  # 505 Clyde Ave NW, Wilson, NC 27893
SERVICE_RADIUS_MI = 10      # storm report must be within this of a served town

ENTITY_RE = re.compile(
    r"\b(LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|CO\b|COMPANY|CHURCH|MINISTR|PROPERTIES|PROPERTY|"
    r"HOLDINGS|ASSOC|ASSOCIATION|CITY OF|TOWN OF|COUNTY|STATE OF|UNITED STATES|BANK|LP|LLP|LTD|PARTNERS|"
    r"PARTNERSHIP|INVEST|REALTY|ENTERPRISE|GROUP|FOUNDATION|SCHOOL|BOARD|HOA|HOMEOWNERS|AUTHORITY|"
    r"DEVELOPMENT|RENTALS|APARTMENTS|MANAGEMENT|VENTURES|CAPITAL|FUND|HOUSING|UNIVERSITY|COLLEGE|"
    r"HOSPITAL|CLUB|LODGE|STORAGE|FARMS?\b|MOTORS|SERVICES|INDUSTRIES|TRUST CO)\b")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def get_json(url, params=None, timeout=90, tries=5):
    if params:
        url = url + "?" + urllib.parse.urlencode(params)
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except Exception as e:  # network hiccups, truncated bodies
            last = e
            if shutil.which("curl"):  # some hosts reset Python's TLS client intermittently; curl is steadier
                try:
                    out = subprocess.run(["curl", "-sS", "-L", "-m", str(timeout), "-A", UA, url],
                                         capture_output=True, check=True, timeout=timeout + 10).stdout
                    return json.loads(out.decode("utf-8", "replace"))
                except Exception as e2:
                    last = e2
            time.sleep(3 * (i + 1))
    raise RuntimeError(f"GET failed {url[:120]}: {last}")


def miles(a, b):
    (la1, lo1), (la2, lo2) = a, b
    r = 3958.8
    p1, p2 = math.radians(la1), math.radians(la2)
    dp, dl = p2 - p1, math.radians(lo2 - lo1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def nearest_town(pt):
    t = min(TOWNS, key=lambda k: miles(pt, TOWNS[k]))
    return t, round(miles(pt, TOWNS[t]), 1)


# ---------------------------------------------------------------- storms
def classify(p):
    t, mag = p["typetext"], p.get("magnitude")
    try:
        m = float(mag) if mag not in (None, "") else None
    except ValueError:
        m = None
    if t == "HAIL":
        if m is None or m < 0.75:
            return None
        sev = 40 if m >= 2 else 35 if m >= 1.75 else 30 if m >= 1.25 else 25 if m >= 1 else 12
        rad = 1.5 if m >= 1.75 else 1.0 if m >= 1 else 0.5
        return {"kind": "Hail", "label": f'{m:g}" hail', "magnitude": m, "unit": "in", "severity": sev,
                "radius_mi": rad, "leads": m >= 1.0}
    if t == "TORNADO":
        return {"kind": "Tornado", "label": "Tornado", "magnitude": None, "unit": None, "severity": 40,
                "radius_mi": 1.0, "leads": True}
    if t in ("TSTM WND DMG", "NON-TSTM WND DMG"):
        return {"kind": "Wind", "label": "Wind damage", "magnitude": None, "unit": None, "severity": 25,
                "radius_mi": 0.5, "leads": True}
    if t in ("TSTM WND GST", "NON-TSTM WND GST"):
        if m is None or m < 58:
            return None
        return {"kind": "Wind", "label": f"{m:g} mph gust", "magnitude": m, "unit": "mph",
                "severity": 30 if m >= 70 else 20, "radius_mi": 0.75, "leads": True}
    if t == "SNOW/ICE DMG":
        return {"kind": "Ice", "label": "Ice/snow damage", "magnitude": None, "unit": None, "severity": 15,
                "radius_mi": 0.5, "leads": False}
    return None


def iem_chunks(url, extra, days, label):
    """Fetch an IEM GeoJSON archive in 15-day windows; split and retry windows the server resets."""
    end = dt.datetime.now(dt.timezone.utc)
    start = end - dt.timedelta(days=days)
    chunks, s = [], start
    while s < end:
        e = min(s + dt.timedelta(days=15), end)
        chunks.append((s, e))
        s = e

    def one(c, depth=0):
        q = {"sts": c[0].strftime("%Y-%m-%dT%H:%MZ"), "ets": c[1].strftime("%Y-%m-%dT%H:%MZ"), **extra}
        try:
            return get_json(url, q, timeout=150, tries=3).get("features", [])
        except Exception as e:
            if depth < 4 and (c[1] - c[0]) > dt.timedelta(days=2):  # split the range and retry each half
                mid = c[0] + (c[1] - c[0]) / 2
                log(f"  splitting {label} {q['sts']}..{q['ets']} after error: {e}")
                return one((c[0], mid), depth + 1) + one((mid, c[1]), depth + 1)
            log(f"  {label.upper()} CHUNK SKIPPED:", q["sts"], q["ets"], e)
            return []

    feats = []
    for c in chunks:  # sequential: the IEM archive resets parallel connections
        feats.extend(one(c))
        time.sleep(1)
    return feats


def fetch_storms(days):
    feats = iem_chunks(IEM_LSR, {"wfos": "RAH,MHX"}, days, "storm")
    log(f"storm reports downloaded: {len(feats)}")

    seen, storms = set(), []
    for f in feats:
        p = f["properties"]
        c = classify(p)
        if not c or p.get("lat") is None:
            continue
        pt = (p["lat"], p["lon"])
        town, dist = nearest_town(pt)
        if dist > SERVICE_RADIUS_MI:
            continue
        key = (p["valid"][:16], p["typetext"], round(p["lat"], 2), round(p["lon"], 2))
        if key in seen:  # IEM repeats reports issued in multiple products
            continue
        seen.add(key)
        storms.append({
            "id": f"S{len(storms)+1:04d}",
            "time": p["valid"], "type": p["typetext"], **c,
            "lat": p["lat"], "lon": p["lon"], "location": p["city"], "county": p["county"],
            "nearest_town": town, "town_distance_mi": dist,
            "miles_from_hq": round(miles(pt, HQ), 1),
            "remark": (p.get("remark") or "").strip(), "reported_by": p.get("source"),
            "nws_office": p.get("wfo"), "product_id": p.get("product_id"),
            "source": "NOAA/NWS Local Storm Report",
            "source_url": f"https://mesonet.agron.iastate.edu/p.php?pid={p.get('product_id')}",
        })
    storms.sort(key=lambda s: s["time"], reverse=True)
    log(f"qualifying storm reports in service area: {len(storms)}")
    return storms


# ---------------------------------------------------------------- parcels
PARCEL_FIELDS = ("parno,ownname,ownname2,mailadd,munit,mcity,mstate,mzip,siteadd,sunit,scity,szip,parval,improvval,"
                 "structyear,parusedesc,parusedsc2,saledatetx,cntyname,gisacres,struct")


def is_entity(name):
    return bool(name and ENTITY_RE.search(name.upper()))


def parcels_near(storm, cap):
    q = {"where": "improvval > 15000", "geometry": f'{storm["lon"]},{storm["lat"]}',
         "geometryType": "esriGeometryPoint", "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
         "distance": storm["radius_mi"], "units": "esriSRUnit_StatuteMile", "outFields": PARCEL_FIELDS,
         "returnGeometry": "true", "outSR": 4326, "resultRecordCount": 2000, "f": "json"}
    d = get_json(PARCELS, q, timeout=120)
    out = []
    for f in d.get("features", []):
        a, g = f["attributes"], f.get("geometry") or {}
        if "x" not in g:
            continue
        a["lat"], a["lon"] = g["y"], g["x"]
        a["dist_mi"] = miles((storm["lat"], storm["lon"]), (g["y"], g["x"]))
        out.append(a)
    out.sort(key=lambda a: a["dist_mi"])
    return out[:cap]


def clean(s):
    return re.sub(r"\s+", " ", (s or "").strip())


LOCAL_PLACES = {"Apex", "Morrisville", "Fuquay-Varina", "Rolesville", "Benson", "Four Oaks", "Wilsons Mills", "Princeville",
                "Battleboro", "Sharpsburg", "Mount Olive", "Grantham", "Kinston", "Snow Hill", "Hookerton", "Walstonburg",
                "Louisburg", "Youngsville", "Franklinton", "Bunn", "Angier", "Willow Spring", "Newton Grove", "Seven Springs",
                "La Grange", "Grifton", "Bethel", "Conetoe", "Speed", "Whitakers", "Enfield", "Nashville", "Momeyer", "Coats"}


def site_city(scity, pt):
    """County 'site city' is sometimes the owner's mailing city (e.g. 'Atlanta'); trust it only if it's local."""
    c = clean(scity).title()
    if c and (c in TOWNS or c in LOCAL_PLACES):
        return c
    return nearest_town(pt)[0]


def score_lead(storm, a, now):
    pts, why = 0, []
    pts += storm["severity"]; why.append(f'{storm["label"]} (+{storm["severity"]})')
    d = a["dist_mi"]
    b = 15 if d <= 0.25 else 10 if d <= 0.5 else 5 if d <= 1 else 0
    if b: pts += b; why.append(f"{d:.2f} mi from report (+{b})")
    age = (now - dt.datetime.fromisoformat(storm["time"].replace("Z", "+00:00"))).days
    r = 20 if age <= 3 else 15 if age <= 14 else 10 if age <= 30 else 5 if age <= 90 else 0
    if r: pts += r; why.append(f"storm {age} days ago (+{r})")
    yb = a.get("structyear") or 0
    if 1900 < yb:
        roof_age = now.year - yb
        y = 15 if roof_age >= 30 else 12 if roof_age >= 20 else 6 if roof_age >= 14 else 0
        if y: pts += y; why.append(f"built {yb} (+{y})")
    sale = (a.get("saledatetx") or "")[:4]
    if sale.isdigit() and now.year - int(sale) >= 15:
        pts += 3; why.append(f"owned since {sale} (+3)")
    if (a.get("parval") or 0) >= 300000:
        pts += 5; why.append("value ≥ $300k (+5)")
    return min(pts, 100), why, age


def tier(score):
    return "Hot" if score >= 70 else "Warm" if score >= 50 else "Cool"


def property_fields(a, now, private):
    """Everything a lead says about the property itself (shared by report- and warning-based leads)."""
    owner = clean(a.get("ownname"))
    owner2 = clean(a.get("ownname2"))
    entity = is_entity(owner)
    use = clean(a.get("parusedsc2") or a.get("parusedesc")).title()
    usetxt = (a.get("parusedesc") or "") + " " + (a.get("parusedsc2") or "")
    commercial = bool(re.search(r"COMM|INDUS|OFFICE|RETAIL|EXEMPT|CHURCH|INSTIT|MULTI|APART|WAREH|STORE|SHOP|"
                                r"RESTAUR|HOTEL|MOTEL|BANK|SCHOOL|MEDICAL|SERVICE STATION|AUTO", usetxt, re.I))
    if entity and not commercial and not re.search(r"RES|SINGLE|MOBILE|MANUF|DWELL|\bR\b|RS\b", usetxt, re.I):
        commercial = True  # entity owner, non-residential or unknown use
    site = "" if clean(a.get("siteadd")) in ("", "0") else clean(a.get("siteadd"))
    site = site + (f' {clean(a.get("sunit"))}' if clean(a.get("sunit")) else "")
    city = site_city(a.get("scity"), (a["lat"], a["lon"]))
    mail = ", ".join(x for x in [clean(a.get("mailadd")) + (f' {clean(a.get("munit"))}' if clean(a.get("munit")) else ""),
                                 clean(a.get("mcity")), f'{clean(a.get("mstate"))} {clean(a.get("mzip"))[:5]}'.strip()] if x)
    madd = clean(a.get("mailadd")).upper()
    absentee = bool(site and madd and not re.match(r"(PO|P O|P\.O\.)\s*BOX|BOX\b", madd)
                    and site.upper().split()[0:2] != madd.split()[0:2])
    show_name = private or entity
    yb = a.get("structyear") or 0
    return {
        "property_type": "Commercial" if commercial else "Residential",
        "land_use": use or None,
        "address": site or None, "city": city, "county": clean(a.get("cntyname")),
        "nearest_service_town": nearest_town((a["lat"], a["lon"]))[0],
        "lat": round(a["lat"], 6), "lon": round(a["lon"], 6),
        "year_built": yb if yb > 1800 else None,
        "est_roof_age": (now.year - yb) if yb > 1800 else None,
        "parcel_value": a.get("parval"), "building_value": a.get("improvval"),
        "acres": a.get("gisacres"), "last_sale": (a.get("saledatetx") or "")[:4] or None,
        "parcel_id": a.get("parno"),
        "owner": (owner + (f" & {owner2}" if owner2 else "")) if show_name else "Private owner (on file)",
        "owner_is_entity": entity,
        "mailing_address": mail if show_name else ("On file – county record" if mail else None),
        "absentee_owner": absentee,
        "contact": {
            "phone": None, "email": None,
            "direct_mail": bool(mail),
            "lookup": ([{"label": "NC Secretary of State business search",
                         "url": "https://www.sosnc.gov/online_services/search/by_title/_Business_Registration"},
                        {"label": "Web search for owner",
                         "url": "https://www.google.com/search?q=" + urllib.parse.quote(f'"{owner}" {city} NC')}]
                       if entity else []),
        },
        "maps_url": f'https://www.google.com/maps/search/?api=1&query={a["lat"]:.6f},{a["lon"]:.6f}',
    }


def build_leads(storms, days, cap, private):
    now = dt.datetime.now(dt.timezone.utc)
    cutoff = now - dt.timedelta(days=days)
    targets, taken = [], []
    for s in storms:  # newest first; skip reports within 0.4 mi of one already queried that day
        if not s["leads"] or dt.datetime.fromisoformat(s["time"].replace("Z", "+00:00")) < cutoff:
            continue
        if any(t["time"][:10] == s["time"][:10] and miles((t["lat"], t["lon"]), (s["lat"], s["lon"])) < 0.4
               for t in taken):
            continue
        taken.append(s); targets.append(s)
    log(f"querying parcels for {len(targets)} storm reports ...")

    results = {}
    with cf.ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(parcels_near, s, cap): s for s in targets}
        for i, fu in enumerate(cf.as_completed(futs), 1):
            s = futs[fu]
            try:
                results[s["id"]] = fu.result()
            except Exception as e:
                log("  parcel query failed", s["id"], e)
            if i % 10 == 0:
                log(f"  {i}/{len(targets)}")

    leads = {}
    for s in targets:
        for a in results.get(s["id"], []):
            pid = f'{a.get("cntyname")}-{a.get("parno")}'
            score, why, age = score_lead(s, a, now)
            if pid in leads and leads[pid]["score"] >= score:
                leads[pid]["storm_hits"] += 1
                continue
            prop = property_fields(a, now, private)
            if prop["absentee_owner"]:
                score = min(100, score + 2); why.append("absentee owner / landlord (+2)")
            leads[pid] = {
                "id": pid, "score": score, "tier": tier(score), "score_reasons": why,
                "date": s["time"], "days_since_storm": age,
                "lead_basis": "Confirmed report",
                "source": "NOAA Storm Report × NC OneMap Parcels",
                "storm_id": s["id"], "storm_kind": s["kind"], "storm_label": s["label"],
                "storm_location": s["location"], "distance_to_report_mi": round(a["dist_mi"], 2),
                "storm_hits": 1, **prop,
            }
    out = sorted(leads.values(), key=lambda l: (-l["score"], l["date"]))
    log(f"property leads (confirmed reports): {len(out)}")
    return out


# ---------------------------------------------------------------- NWS warning history
def _in_ring(lon, lat, ring):
    inside, j = False, len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def in_geom(lat, lon, geom):
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    return any(_in_ring(lon, lat, poly[0]) and not any(_in_ring(lon, lat, h) for h in poly[1:]) for poly in polys)


def _t(iso):
    return dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))


def warning_meta(phen, sig, hail=None, wind=None, tornado_tag=None, damage=None):
    """kind, short label and base severity for a warning. Severities sit below confirmed reports on purpose."""
    tags = []
    if hail: tags.append(f'{hail:g}" hail')
    if wind: tags.append(f"{wind:g} mph")
    if phen == "TO":
        kind, label, sev = "Tornado", "Tornado Warning", 25
    elif phen == "EW":
        kind, label, sev = "Wind", "Extreme Wind Warning", 25
    elif phen == "HU":
        kind, label, sev = "Wind", "Hurricane Warning", 25
    elif phen == "SV":
        kind = "Hail" if (hail or 0) >= 1.0 else "Wind"
        label = "Severe T-storm Warning"
        sev = 22 if (hail or 0) >= 1.75 or (wind or 0) >= 80 else 18 if (hail or 0) >= 1.0 or (wind or 0) >= 70 else 12
    elif phen == "HW":
        kind, label, sev = ("Wind", "High Wind Warning", 15) if sig == "W" else ("Wind", "High Wind Watch", 0)
    elif phen == "TR":
        kind, label, sev = "Wind", "Tropical Storm Warning", 15
    elif phen == "IS":
        kind, label, sev = "Ice", "Ice Storm Warning", 12
    elif phen == "WI":
        kind, label, sev = "Wind", "Wind Advisory", 0  # context only: below damaging thresholds
    else:
        return None
    if damage and str(damage).upper() in ("CONSIDERABLE", "DESTRUCTIVE", "CATASTROPHIC") and sev:
        sev += 5; tags.append(f"{str(damage).lower()} damage tag")
    if tornado_tag and phen == "TO":
        tags.append(str(tornado_tag).lower())
    return {"kind": kind, "label": label + (f" ({', '.join(tags)})" if tags else ""), "type": label, "severity": sev}


def round_geom(geom):
    def r(c):
        return [round(c[0], 3), round(c[1], 3)]
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    return [[r(c) for c in poly[0]] for poly in polys]


def fetch_warnings(days, storms):
    """Every warning that touched Alliance's service area, flagged confirmed (a storm report fell inside it)
    or unconfirmed (warned, but nobody reported damage: common in rural areas)."""
    out = {}
    # (a) polygon warnings: severe thunderstorm, tornado, extreme wind
    feats = iem_chunks(IEM_SBW, {"wfos": "RAH,MHX"}, days, "warning polygon")
    log(f"warning polygons downloaded: {len(feats)}")
    for f in feats:
        p, g = f["properties"], f.get("geometry")
        if p.get("significance") != "W" or p.get("phenomena") not in ("SV", "TO", "EW") or not g:
            continue
        key = f'{p["wfo"]}-{p["year"]}-{p["phenomena"]}-{p["eventid"]}'
        hail, wind = p.get("max_hailtag") or p.get("hailtag"), p.get("max_windtag") or p.get("windtag")
        if key in out:  # keep the first (NEW) polygon; carry the strongest tags from follow-ups
            w = out[key]
            w["hailtag"] = max(w["hailtag"] or 0, hail or 0) or None
            w["windtag"] = max(w["windtag"] or 0, wind or 0) or None
            continue
        towns = [t for t, (la, lo) in TOWNS.items() if in_geom(la, lo, g)]
        if not towns:
            continue
        out[key] = {"id": key, "phen": p["phenomena"], "sig": "W", "wfo": p["wfo"],
                    "issue": p["issue"], "expire": p.get("expire_utc") or p["expire"],
                    "hailtag": hail, "windtag": wind, "tornadotag": p.get("tornadotag"),
                    "damagetag": p.get("damagetag"),
                    "threat": " / ".join(x for x in [p.get("hailthreat"), p.get("windthreat")] if x) or None,
                    "towns": towns, "counties": sorted({TOWN_COUNTY[t] for t in towns}),
                    "geometry": round_geom(g), "_geom": g, "source_url": p.get("href"), "scope": "Polygon"}
    # (b) zone warnings: high wind, tropical storm, hurricane, ice storm, wind advisory
    sdate = (dt.date.today() - dt.timedelta(days=days)).isoformat()
    edate = (dt.date.today() + dt.timedelta(days=1)).isoformat()
    for ugc, county in ZONES.items():
        try:
            evs = get_json(IEM_UGC, {"ugc": ugc, "sdate": sdate, "edate": edate}, timeout=90).get("events", [])
        except Exception as e:
            log("  zone history failed", ugc, e); continue
        for e in evs:
            ph, sg = e["phenomena"], e["significance"]
            if (ph, sg) not in {("HW", "W"), ("EW", "W"), ("TR", "W"), ("HU", "W"), ("IS", "W"), ("WI", "Y")}:
                continue
            key = f'{e["wfo"]}-{e["issue"][:4]}-{ph}{sg}-{e["eventid"]}'
            towns = [t for t, c in TOWN_COUNTY.items() if c == county]
            if key in out:
                w = out[key]
                w["counties"] = sorted(set(w["counties"]) | {county}); w["towns"] = sorted(set(w["towns"]) | set(towns))
                continue
            out[key] = {"id": key, "phen": ph, "sig": sg, "wfo": e["wfo"], "issue": e["issue"], "expire": e["expire"],
                        "hailtag": None, "windtag": None, "tornadotag": None, "damagetag": None, "threat": None,
                        "towns": towns, "counties": [county], "geometry": None, "_geom": None,
                        "source_url": "https://mesonet.agron.iastate.edu" + e["url"], "scope": "Zone (county-wide)"}
        time.sleep(0.5)

    warnings = []
    for w in out.values():
        m = warning_meta(w["phen"], w["sig"], w["hailtag"], w["windtag"], w["tornadotag"], w["damagetag"])
        if not m:
            continue
        t0, t1 = _t(w["issue"]) - dt.timedelta(minutes=15), _t(w["expire"]) + dt.timedelta(minutes=30)
        hits = []
        for s in storms:
            if not (t0 <= _t(s["time"]) <= t1):
                continue
            if (w["_geom"] and in_geom(s["lat"], s["lon"], w["_geom"])) or (not w["_geom"] and s["county"] in w["counties"]):
                hits.append(s["id"])
        w.pop("_geom")
        w.update(m)
        w.update({"confirmed": bool(hits), "report_ids": hits, "report_count": len(hits),
                  "source": "NWS warning (IEM VTEC archive)", "lead_count": 0})
        warnings.append(w)
    warnings.sort(key=lambda w: w["issue"], reverse=True)
    log(f"warnings in service area: {len(warnings)} "
        f"({sum(not w['confirmed'] for w in warnings)} with no storm report inside)")
    return warnings


WARN_RADIUS_MI = 1.0   # around each warned service town
WARN_CAP = 40          # best roof prospects kept per warned town


def parcels_around_town(town):
    la, lo = TOWNS[town]
    return parcels_near({"lat": la, "lon": lo, "radius_mi": WARN_RADIUS_MI}, 2000)


def build_warning_leads(warnings, days, private, existing_ids):
    """Leads for warned areas with no confirmed report. Scored lower than confirmed leads, no distance bonus."""
    now = dt.datetime.now(dt.timezone.utc)
    cutoff = now - dt.timedelta(days=days)
    elig = [w for w in warnings if not w["confirmed"] and w["severity"] > 0 and _t(w["issue"]) >= cutoff]
    towns = sorted({t for w in elig for t in w["towns"]})
    log(f"warning-only leads: {len(elig)} unconfirmed warnings over {len(towns)} towns ...")
    cache = {}
    with cf.ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(parcels_around_town, t): t for t in towns}
        for fu in cf.as_completed(futs):
            try:
                cache[futs[fu]] = fu.result()
            except Exception as e:
                log("  town parcel query failed", futs[fu], e)

    leads, per_warning = {}, {}
    for w in sorted(elig, key=lambda w: w["issue"]):  # oldest first so newer warnings overwrite
        storm = {"severity": w["severity"], "label": w["label"] + " – no storm report filed", "time": w["issue"]}
        for town in w["towns"]:
            scored = []
            for a in cache.get(town, []):
                pid = f'{a.get("cntyname")}-{a.get("parno")}'
                if pid in existing_ids:
                    continue  # a confirmed report already covers this property
                sc, why, age = score_lead(storm, dict(a, dist_mi=99), now)
                scored.append((sc, why, age, pid, a))
            scored.sort(key=lambda x: -x[0])
            for sc, why, age, pid, a in scored[:WARN_CAP]:
                if pid in leads and leads[pid]["score"] > sc:
                    leads[pid]["storm_hits"] += 1
                    continue
                prop = property_fields(a, now, private)
                if prop["absentee_owner"]:
                    sc = min(100, sc + 2); why = why + ["absentee owner / landlord (+2)"]
                why = why + [f"unconfirmed: inside the warned area, but no storm report filed"]
                hits = leads[pid]["storm_hits"] + 1 if pid in leads else 1
                leads[pid] = {
                    "id": pid, "score": sc, "tier": tier(sc), "score_reasons": why,
                    "date": w["issue"], "days_since_storm": age,
                    "lead_basis": "Warning only",
                    "source": "NWS Warning (unconfirmed) × NC OneMap Parcels",
                    "storm_id": w["id"], "storm_kind": w["kind"], "storm_label": w["label"],
                    "storm_location": f"{town} (warned area)", "distance_to_report_mi": None,
                    "storm_hits": hits, **prop,
                }
    for l in leads.values():
        per_warning[l["storm_id"]] = per_warning.get(l["storm_id"], 0) + 1
    for w in warnings:
        w["lead_count"] = per_warning.get(w["id"], 0)
    out = sorted(leads.values(), key=lambda l: (-l["score"], l["date"]))
    log(f"property leads (warning only): {len(out)}")
    return out


# ---------------------------------------------------------------- permits
PERMIT_RE = r"ROOF|SHINGLE|STORM|TREE|SIDING|GUTTER|EXTERIOR|DAMAGE|FIRE|LEAK|REPAIR|SKIN|FACADE"


PERMIT_CONTRACTOR_CAP = 40  # below the Warm threshold (50): someone already has the job


def score_permit(commercial, roof, cost, days, has_contractor):
    """Permit lead score. A contractor on the permit means the job is taken, so it is capped at Cool;
    those rows stay visible for competitor and neighbor intel."""
    s, why = 0, []
    v = 30 if commercial else 15; s += v; why.append(f'{"commercial" if commercial else "residential"} property (+{v})')
    v = 25 if roof else 10; s += v; why.append(f'{"roof work" if roof else "exterior / repair work"} (+{v})')
    v = 20 if cost >= 250000 else 12 if cost >= 50000 else 5 if cost > 0 else 0
    if v: s += v; why.append(f"est. cost ${cost:,.0f} (+{v})")
    v = 20 if days <= 14 else 12 if days <= 45 else 5
    s += v; why.append(f"issued {days} days ago (+{v})")
    s = min(s, 100)
    if has_contractor:
        if s > PERMIT_CONTRACTOR_CAP:
            why.append(f"contractor already assigned: capped at {PERMIT_CONTRACTOR_CAP} (Cool)")
            s = PERMIT_CONTRACTOR_CAP
        else:
            why.append("contractor already assigned")
    else:
        why.append("no contractor listed: owner-permitted, open to a bid")
    return s, why


def fetch_permits(private):
    where = " OR ".join(f"UPPER(proposedworkdescription) LIKE '%{w}%'"
                        for w in ["ROOF", "SHINGLE", "STORM", "TREE", "SIDING", "GUTTER", "EXTERIOR", "DAMAGE", "FIRE"])
    flds = ("permitnum,issueddate,proposedworkdescription,workclassmapped,permitclassmapped,estprojectcost,"
            "contractorcompanyname,contractordba,contractorphone,contractoremail,contractorcity,originaladdress1,"
            "originalcity,originalzip,parcelownername,parcelowneraddress1,parcelowneraddress2,landusedescription,"
            "latitude_perm,longitude_perm,statuscurrentmapped,numberstories,totalsqft")
    d = get_json(RALEIGH_PERMITS, {"where": where, "outFields": flds, "returnGeometry": "false",
                                   "resultRecordCount": 2000, "orderByFields": "issueddate DESC", "f": "json"})
    now = dt.datetime.now(dt.timezone.utc)
    out = []
    for f in d.get("features", []):
        a = f["attributes"]
        desc = clean(a.get("proposedworkdescription"))
        if not re.search(PERMIT_RE, desc.upper()):
            continue
        issued = dt.datetime.fromtimestamp((a.get("issueddate") or 0) / 1000, dt.timezone.utc)
        owner = clean(a.get("parcelownername"))
        entity = is_entity(owner)
        commercial = (a.get("permitclassmapped") or "") == "Non-Residential"
        D = re.sub(r"ROOF\s*-?\s*TOP\s+(UNIT|EQUIP|HVAC|MECH)|ROOFTOP\s+(UNIT|EQUIP|HVAC|MECH)|\bRTUS?\b", "", desc.upper())
        if not re.search(PERMIT_RE, D):
            continue  # only matched because of rooftop HVAC equipment
        roof = bool(re.search(r"ROOF|SHINGLE", D))
        cost = a.get("estprojectcost") or 0
        days = (now - issued).days
        contractor = clean(a.get("contractorcompanyname")) or clean(a.get("contractordba"))
        s, why = score_permit(commercial, roof, cost, days, bool(contractor))
        lat, lon = a.get("latitude_perm"), a.get("longitude_perm")
        ok_geo = isinstance(lat, (int, float)) and isinstance(lon, (int, float)) and lat
        show = private or entity
        out.append({
            "id": a.get("permitnum"), "date": issued.isoformat(), "days_ago": days,
            "source": "City of Raleigh Open Data – Building Permits",
            "source_url": "https://data-ral.opendata.arcgis.com/",
            "score": s, "tier": tier(s), "score_reasons": why,
            "lead_type": ("Commercial roof/exterior project" if commercial else "Residential roof/exterior project"),
            "is_roof_work": roof, "property_type": "Commercial" if commercial else "Residential",
            "description": desc, "work_class": a.get("workclassmapped"), "status": a.get("statuscurrentmapped"),
            "est_project_cost": cost or None, "stories": a.get("numberstories"), "sqft": a.get("totalsqft"),
            "address": clean(a.get("originaladdress1")), "city": clean(a.get("originalcity")).title(),
            "zip": clean(a.get("originalzip")),
            "owner": owner if show else "Private owner (on file)", "owner_is_entity": entity,
            "owner_mailing": (", ".join(x for x in [clean(a.get("parcelowneraddress1")), clean(a.get("parcelowneraddress2"))] if x)
                              if show else None),
            "contractor": clean(a.get("contractorcompanyname")) or clean(a.get("contractordba")) or None,
            "contractor_phone": clean(a.get("contractorphone")) or None,
            "contractor_email": clean(a.get("contractoremail")) or None,
            "lat": round(lat, 6) if ok_geo else None, "lon": round(lon, 6) if ok_geo else None,
            "maps_url": (f"https://www.google.com/maps/search/?api=1&query={lat:.6f},{lon:.6f}" if ok_geo else None),
        })
    log(f"permit records: {len(out)}")
    return out


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mask-owners", action="store_true", help="hide individual homeowners' names and mailing addresses")
    ap.add_argument("--private", action="store_true", help=argparse.SUPPRESS)  # legacy flag; names are now the default
    ap.add_argument("--storm-days", type=int, default=365)
    ap.add_argument("--lead-days", type=int, default=180, help="storms this recent generate property leads")
    ap.add_argument("--cap", type=int, default=60, help="max properties per storm report")
    args = ap.parse_args()
    named = not args.mask_owners
    os.makedirs(DATA, exist_ok=True)

    storms = fetch_storms(args.storm_days)
    leads = build_leads(storms, args.lead_days, args.cap, named)
    try:
        warnings = fetch_warnings(args.storm_days, storms)
        leads += build_warning_leads(warnings, args.lead_days, named, {l["id"] for l in leads})
    except Exception as e:
        log("warnings failed:", e); warnings = []
    try:
        permits = fetch_permits(named)
    except Exception as e:
        log("permits failed:", e); permits = []

    meta = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "mode": "named owners" if named else "masked owners",
        "storm_window_days": args.storm_days, "lead_window_days": args.lead_days,
        "counts": {"storms": len(storms), "warnings": len(warnings), "property_leads": len(leads),
                   "warning_only_leads": sum(l["lead_basis"] == "Warning only" for l in leads), "permits": len(permits)},
        "towns": {k: list(v) for k, v in TOWNS.items()}, "hq": list(HQ),
        "sources": [
            {"name": "NOAA/NWS Local Storm Reports (IEM archive)", "url": "https://mesonet.agron.iastate.edu/request/gis/lsrs.phtml",
             "use": "Where and when hail, tornadoes and damaging wind were confirmed"},
            {"name": "NWS warning history (IEM VTEC archive)", "url": "https://mesonet.agron.iastate.edu/vtec/",
             "use": "Severe thunderstorm, tornado, high/extreme wind, tropical and ice storm warnings, confirmed or not"},
            {"name": "NWS active alerts API", "url": "https://api.weather.gov/alerts/active?area=NC",
             "use": "Live warnings, loaded in the browser"},
            {"name": "NC OneMap statewide parcels", "url": "https://www.nconemap.gov/pages/parcels",
             "use": "Property address, owner of record, mailing address, year built, value"},
            {"name": "City of Raleigh building permits (180 days)", "url": "https://data-ral.opendata.arcgis.com/",
             "use": "Roof/exterior permits: commercial leads and competitor activity"},
        ],
    }
    for name, obj in [("storms", storms), ("warnings", warnings), ("leads", leads), ("permits", permits), ("meta", meta)]:
        with open(os.path.join(DATA, f"{name}.json"), "w") as fh:
            json.dump(obj, fh, separators=(",", ":"), default=str)
    log("done:", meta["counts"])


if __name__ == "__main__":
    main()
