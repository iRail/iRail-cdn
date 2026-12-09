# iRail CDN

The NMBS/SNCB timetable as **[Linked Connections 2.0-alpha](https://linkedconnections.org/specification/2-0-alpha)**, built in GitHub Actions with the latest [gtfs2lc](https://github.com/linkedconnections/gtfs2lc) `feat-arrow` converter and published on GitHub Pages. The five core Arrow tables follow LC exactly; iRail adds a separately versioned extension profile (`1-alpha`) with raw aliases, an integrity catalog and static enrichment. There is no calls dataset: consumers reconstruct stop visits from connections.

This repository publishes the planned timetable ([phase 1 of PLAN.md](PLAN.md#delivery-order)) and latest GTFS-RT snapshots through Cloudflare. The contracts in [specs/](specs/README.md) also describe later live products (normalized real-time, occupancy, compositions and LDES).

## Planned data on GitHub Pages

The workflow [publish-planned.yml](.github/workflows/publish-planned.yml) runs daily (07:25 UTC), on manual dispatch and when the pipeline changes. It never needs Cloudflare or RIV credentials.

| Step | Script | Result |
| --- | --- | --- |
| Check | `npm run check:planned` | Contracts, fixture conversion with the converter, validation, assembly/retention, independent reader. Also runs in [ci.yml](.github/workflows/ci.yml) for every push and pull request. |
| Restore | [restore-pages.mjs](scripts/restore-pages.mjs) | Re-downloads the retained releases of the live site and verifies them against `releases/index.json` and each release's integrity catalog. A fresh Pages deployment only contains what the new artifact contains. |
| Stations | [lib/stations.mjs](scripts/lib/stations.mjs) | Verifies the pinned iRail/stations checkout and strictly parses `stations.csv`; a malformed row fails the build. |
| Convert | [build-sncb.mjs](scripts/build-sncb.mjs), [convert-gtfs.mjs](scripts/convert-gtfs.mjs) | Downloads the BMC archive from FlatTurtle, strips known BMC namespaces in a disposable copy, reduces platform references to station stops, runs the latest `feat-arrow` of gtfs2lc ([config/converter.json](config/converter.json); the commit is recorded in `irail.json` and in the release id) with the shared [identity policy](config/sources.json), then adds `stop/trip/route-enrichment.arrow`, `identity-strategy.json` and `irail.json` (integrity catalog) without touching core Arrow bytes. |
| Validate | [validate-release.mjs](scripts/validate-release.mjs) | Pinned LC schemas, metadata, foreign keys, page bounds/regions, hashes/counts/media types, extension joins. |
| Assemble | [assemble-pages.mjs](scripts/assemble-pages.mjs) | New release + retained releases + latest `manifest.jsonld` + `releases/index.json` + `index.html` + `.nojekyll`; size budget and retention from [config/sncb.json](config/sncb.json). Writes the destination only when everything validates. |
| Deploy / verify | `configure-pages`, `upload-pages-artifact`, `deploy-pages`, [check-pages.mjs](scripts/check-pages.mjs) | Serialized (`concurrency: pages`), deployment-scoped `pages: write` / `id-token: write`, then an informational native HTTP report. A verified, immutable rollback artifact is kept for 30 days. |

One-time setup: *Settings → Pages → Source: GitHub Actions*. The public base path comes from `actions/configure-pages` (`/iRail-cdn` for the project site, empty for a custom domain) and is passed as `--prefix`; it changes links, never entity IRIs. The GTFS URL defaults to [config/sncb.json](config/sncb.json) and can be overridden with the repository variable `SNCB_GTFS_URL` or the dispatch input.

Published layout (the same under any prefix):

```
manifest.jsonld                         latest discovery (short caching)
index.html, .nojekyll, releases/index.json
releases/<releaseId>/manifest.jsonld    immutable copy; also stops/trips/routes/transfers.arrow,
                                        connections/<region>/<bucket>/NNNNN.arrow, *-enrichment.arrow,
                                        irail.json (catalog, capabilities, provenance), identity-strategy.json
```

Run the whole pipeline locally (Node 24, a clean checkout of gtfs2lc `feat-arrow`, no credentials):

```sh
git clone -b feat-arrow https://github.com/linkedconnections/gtfs2lc ../gtfs2lc && (cd ../gtfs2lc && npm ci)
npm ci
npm run build:sncb -- --prefix /iRail-cdn --days-back 0 --days-forward 3     # downloads the SNCB GTFS; or --archive file.zip
npm run assemble:pages -- --prefix /iRail-cdn
npm run serve:planned -- --prefix /iRail-cdn                                  # http://127.0.0.1:8080/iRail-cdn/manifest.jsonld
```

Use `GTFS2LC_DIR` or `--converter` for another checkout; a checkout with local modifications is refused (its commit would not describe the build) unless `--allow-modified` is given (development only). The local server proves the layout and the reader, **not** GitHub Pages' header behavior.

**Base URIs.** One identifier per concept: a station is `http://irail.be/stations/NMBS/00<hafas>` (the iRail identifier; it is also the core stop that connections use), a platform is `<station IRI>#<platform>` (extension `platforms.arrow`, dereferences to the station), a vehicle is `http://irail.be/vehicle/<label><number>`. Trips, routes, runs and connections live under `https://irail.be/id/nmbs-sncb/`. The GTFS parent-station and platform rows are removed before conversion, so the core has one stop per station. The API's legacy connection IRI (`http://irail.be/connections/<hafas>/<date>/<vehicle>`) is deliberately not used: the SNCB feed has several scheduled trips with the same vehicle number on one day (for example IC 5130), so it is not unique. See [identifiers](specs/identifiers.md).

**BMC migration.** The default archive is `https://gtfs.flatturtle.cloud/sncb-nmbs/_latest/sncb-nmbs-gtfs.zip`. Only the observed `gs/gt/gr/gc:nmbssncb:` namespaces and the agency alias `nmbssncb` → `NMBS/SNCB` are normalized. Trip suffixes such as `:T123` remain distinct. Station, route, trip, run, connection, platform and vehicle IRI rules stay unchanged; the enrichment tables retain original BMC stop/trip/route/agency IDs for lookup. A removed trip is not guessed to be another trip. An existing `SNCB_GTFS_URL` repository variable overrides the default: remove it or set it to the BMC archive during rollout.

**Measured on 7 December 2026** (BMC feed `2026-12-03`, horizon 5 Dec 2026 – 7 Feb 2027, converter `30c8bd2`, local machine): 2,727,144 connections in 263 pages (regions: 1), 444.8 MiB per release, 141 s including normalization and validation. Two comparable releases total about 933 MB before site metadata and fit the 950 MB budget. Retention stays at two releases and fails publication on overflow. Peak memory and GitHub-hosted runner performance still need measurement.

**Through-running trains.** The NMBS/SNCB feeds publish no in-seat (type 4) transfers; a train that continues under another number (7401 → 5130 at Bruxelles-Midi) appears only as a shared `block_id`. gtfs2lc derives type-4 links from consecutive same-day block trips at the same `stop_id` within 25 minutes (42 links on the 2026-11-07 feed). `irail.json` `diagnostics.inSeatTransfers` records that these links are derived. Splits and joins are not represented in either feed.

**Stations.** [iRail/stations](https://github.com/iRail/stations) (CC0), pinned in [config/stations.json](config/stations.json) and checked out by the workflow, supplies the curated station list. It is published as `stations.arrow` (743 stations incl. those outside the feed: neutral name plus French/Dutch/German/English alternatives, TAF/TAP and telegraph codes, country, coordinates, average stops, official transfer time) and fills the same fields in `stop-enrichment.arrow` for every stop and platform of a curated station. A null alternative means the neutral name applies. Locally pass `--stations ../irail-stations` (or `STATIONS_DIR`); without it the dataset is declared `unavailable` and the timetable is still built. Feed stops that the curated list lacks (12 on 8 Nov 2026, mostly foreign stations such as Frankfurt Süd and Nürnberg) are added with `source: gtfs`: feed name and translations, country from the UIC prefix, coordinates, and average runs per day computed from the release's connections; codes and the official transfer time stay null. Platform names, facilities and boarding statistics of that repository are not imported yet.

**Headsigns.** The core `trips.headsign` is the feed's French text. The GTFS also translates headsigns to Dutch, German and English; `headsigns.arrow` publishes them as a lookup keyed by the French headsign (242 distinct values on 8 Nov 2026, 241 with Dutch and 239 with German/English; German/English values are bilingual as in the source).

**Not yet available** (declared `unavailable` in `irail.json`, not published as empty tables): shapes (the feed has no `shapes.txt`), `connectionEnrichment`, `transferEnrichment`, platform overrides from `stop_time_overrides.txt`, a licence IRI (rights text only), and every live overlay. Native Pages conformance (media types, CORS, caching) and an independent browser reading the deployed site are production acceptance steps that need a first deployment.

## Live GTFS-RT (phase 2, first step)

A Cloudflare Worker ([src/gtfs-rt/](src/gtfs-rt/), [wrangler.worker.jsonc](wrangler.worker.jsonc)) republishes both HAFAS and BMC NMBS/SNCB TripUpdates every 30 seconds through R2. The existing `/realtime/sncb/gtfs-rt/trip-updates.pb` URL keeps the original HAFAS bytes. BMC raw bytes live at `/realtime/sncb/bmc/gtfs-rt/trip-updates.pb`; its `trip-updates-irail.pb` companion removes known BMC trip, route and stop namespaces to join the timetable without changing public entity IRIs. Setup, credentials and the free-tier budget are in [docs/cloudflare-setup.md](docs/cloudflare-setup.md); all sources and products are in [specs/sources.md](specs/sources.md). The workflow [deploy-realtime.yml](.github/workflows/deploy-realtime.yml) deploys it. Deploy this Worker before publishing the BMC timetable. The Pages workflow verifies the configured real-time feed before building, keeping the previous deployment if the check fails. RIV, RSS and the real-time normalisation follow.

## Check

Node 24 and a clean checkout of gtfs2lc `feat-arrow` (see the local run above) are all that is needed; no credentials, Worker or Cloudflare tooling.

```sh
GTFS2LC_DIR=../gtfs2lc npm run check:planned
```

`npm run check` additionally typechecks and tests the GTFS-RT Worker (`npm run check:realtime`, no Cloudflare needed). `check:planned` generates the synthetic contract fixtures and runs the contract tests, the SNCB identity tests and the offline end-to-end tests (fixture GTFS → converter → validation → Pages assembly/retention → static server → independent reader). Without a converter checkout the end-to-end tests are skipped; CI sets `REQUIRE_CONVERTER=1`.
