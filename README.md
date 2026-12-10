# Storm Lead Radar: Alliance Roofing (Wilson, NC)

This is a prototype lead dashboard. It turns **public records** into ranked roofing leads for
[Alliance Roofing](https://www.allianceroofing.org/), across its 38-town service area in eastern North Carolina.

**The dashboard is a fixed 30-day snapshot (Oct 7 – Nov 6, 2026).** It does not refresh automatically or on demand.

## What it does

| Step | Public source | Output |
|---|---|---|
| 1. Where did storms hit? | NOAA / NWS Local Storm Reports (RAH + MHX offices, via the Iowa Environmental Mesonet archive) | Confirmed hail, tornado and damaging-wind reports within 10 mi of a service town |
| 2. Which buildings were in the path? | NC OneMap statewide parcels (county assessor data) | Every structure inside the damage radius, with address, owner of record, mailing address, year built and value |
| 2b. Where did the NWS warn, even without a report? | NWS warning history (IEM VTEC archive): severe thunderstorm, tornado, high/extreme wind, tropical storm, hurricane, ice storm warnings, plus wind advisories | Each warning is marked confirmed (a storm report fell inside it) or unconfirmed. Unconfirmed warnings create lower-scored **warning-only leads** in the warned service towns |
| 3. Who is already doing roof work? | City of Raleigh open-data building permits | Commercial roof and exterior projects, competitor activity, neighbor-marketing targets |

Each property lead gets a **0–100 score**: storm severity, distance to the report, recency, roof age,
value and owner type. Leads are tiered **Hot, Warm or Cool**. Open a lead to see its full record and
ready-to-send outreach drafts (mailer, phone/door script, commercial email) written with
Alliance's real offers and credentials, which were scraped from their site.

Other features: an interactive map, filters by date range, source, tier, property type, storm type and town,
sortable tables, CSV export, per-lead pipeline status (saved in the browser), dark mode,
and a client-profile tab with everything scraped from allianceroofing.org.

## Password protection

The site is password-protected. The lead data is **encrypted** (AES-256-GCM, with a key derived from the
password by PBKDF2-SHA256) and committed only as `data/bundle.enc`. Plaintext JSON is git-ignored. The browser decrypts
the bundle after the correct password is entered, so neither the repo nor GitHub Pages serves readable leads.
The password is never committed.

## Business phone lookup (optional)

For company-owned properties, the lead and permit panels look up the owner's public business listing on
Google Maps (phone, website) at the moment a lead is opened. Results are not stored, in line with Google's
Places terms. To turn it on:

1. In Google Cloud, enable **Places API (New)** and create an API key.
2. Restrict the key to **Websites** `https://coalitiontech.github.io/*` and `http://localhost:8811/*`, and to the Places API only.
3. Export it as `GOOGLE_PLACES_KEY` before running `encrypt_data.mjs`, then commit the new bundle.

The key travels inside the encrypted bundle, so it is not in the public repo. Homeowner phones and emails are
never looked up through Google.

## Run locally

Rebuilding pulls the latest public records and replaces the snapshot, so only do it on purpose.

```bash
python3 scripts/build_data.py                              # ~10 min, standard library only
DASHBOARD_PASSWORD='<password>' node scripts/encrypt_data.mjs
python3 -m http.server 8811                                # then open http://localhost:8811
```

To change the password, rerun `encrypt_data.mjs` with the new `DASHBOARD_PASSWORD` and commit `data/bundle.enc`.

The build shows the owner of record for every lead (homeowners and businesses), with the mailing address, as
published in county tax records. The data is only readable behind the dashboard password. To hide individual
homeowners' names and mailing addresses, build with `--mask-owners`.

## Notes and limits

* Lead scores rank where to look first. They are not a damage assessment.
* Public records don't include homeowner phone numbers or emails. Outreach is by mail, door, or a
  compliant skip-trace vendor, and phone numbers must be scrubbed against the National and NC Do-Not-Call lists.
* The City of Wilson and Wilson County don't publish permits as open data. That connector is on the roadmap.

---
Prototype by Coalition Technologies. Not affiliated with NOAA, NWS, NC OneMap or the City of Raleigh.
