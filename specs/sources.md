# Data sources, cadence and products

Overview of what the iRail API consumes and what this provider publishes from it. "Sampled" means checked against live data on 8 November 2026; the rest comes from the iRail API source and [riv.md](riv.md).

| Source | Access | Cadence | Products | State |
| --- | --- | --- | --- | --- |
| GTFS static | BMC archive via FlatTurtle (`config/sncb.json`) | daily | LC connections and reference tables, stations, platforms, headsigns | **done**, GitHub Pages |
| GTFS-RT TripUpdates | Public BMC discovery endpoint (`wrangler.worker.jsonc`) alongside the existing open HAFAS feed; neither needs a key | upstream refreshes every ~30 s | Raw snapshots of both feeds and an identifier-compatible BMC companion | **publisher built**: [Cloudflare setup](../docs/cloudflare-setup.md) |
| RSS disturbances | `belgianrail.be/jp/sncb-nmbs-routeplanner/help.exe/{nl,fr,en,de}?tpl=rss_feed`, no key | minutes | `alerts.arrow`, `alert-entities.arrow` in four languages; selectors are not guessed from missing data | next |
| RIV API | `mobile-riv.api.belgianrail.be`, `x-api-key`, shared budget 40 requests/min | seconds to minutes by priority | `compositions.arrow`, `occupancy.arrow`, `stop-status.arrow`, fresher delays, journey messages | needs a key and a scheduler |
| HTML liveboard | `belgianrail.be/jp/nmbs-realtime/stboard.exe/nn` (scraped by the iRail API) | on demand | platform and status fallback | check whether still needed |
| iRail/stations | GitHub, pinned (CC0) | per release | `stations.arrow`, enrichment | **done** |

RIV endpoints: `dacs` (liveboards with platform and delay), `journey` (occupancy and messages), `journey/detail` (per-stop real-time state), commercial train compositions. They cannot refresh the whole network at 40 requests/min, so a prioritising scheduler is part of that work.

## HAFAS GTFS-RT feed (sampled 8 November 2026)

* About 108 KB per snapshot (25 KB gzipped); a full dataset (`incrementality` 0) with a header timestamp that advances every 30 s; GTFS-RT version 1.0.
* 377 trip updates in the first sample: 372 scheduled, 5 `CANCELED` trips and 162 `SKIPPED` stop updates. Only TripUpdates: no vehicle positions and no alerts.
* Every stop-time update has arrival/departure delay and absolute time. The `stop_id` is platform-level (`8866001_3`): the part after `_` is the platform, which maps to the platform IRI `<station IRI>#3` ([platforms.arrow](arrow-schemas.md#platformsarrow)). It exists only for stops with live updates.
* `trip_id` equals the static GTFS `trip_id` (`88____:007::8200510:8814001:14:1442:20261108`), so the LC `tripTemplate` `https://irail.be/id/nmbs-sncb/trips/{trip_id}` reproduces our trip IRIs. A `stopTemplate` does not (platform ids against station-level core stops); stop updates resolve through the iRail adapter instead.

## Published GTFS-RT objects

| URL | Content | Caching |
| --- | --- | --- |
| `https://cdn.routableconnections.com/realtime/sncb/gtfs-rt/trip-updates.pb` | upstream protobuf, byte for byte, **latest version only** | `max-age=15` |
| `https://cdn.routableconnections.com/realtime/sncb/bmc/gtfs-rt/trip-updates.pb` | BMC protobuf, byte for byte, latest snapshot | `max-age=15` |
| `https://cdn.routableconnections.com/realtime/sncb/bmc/gtfs-rt/trip-updates-irail.pb` | BMC snapshot with known trip/route/stop namespaces removed; linked by the timetable manifest | `max-age=15` |

Each feed timestamp stays in its protobuf header. There is no archive or metadata sidecar. Attribution: NMBS/SNCB real-time data via Belgian Mobility, CC BY 4.0; recorded in the release's `gtfs-rt` source.

## BMC identity migration

The static default is `https://gtfs.flatturtle.cloud/sncb-nmbs/_latest/sncb-nmbs-gtfs.zip`. The real-time endpoint is `https://api-management-discovery-production.azure-api.net/api/gtfs/feed/nmbssncb/rt/trip-update?format=protobuf` (without the query it returns JSON).

Before conversion, the disposable GTFS copy removes only the known `gs:nmbssncb:`, `gt:nmbssncb:`, `gr:nmbssncb:` and `gc:nmbssncb:` prefixes, including foreign keys and translation record selectors. The agency alias `nmbssncb` maps to the historical `NMBS/SNCB`. Duplicate canonical IDs fail the build. Platform stop-time and transfer references collapse to the existing station stop; platform rows remain in `platforms.arrow`. Raw BMC stop/trip/route/agency IDs remain in enrichment. The source namespace stays `nmbs-sncb`, and `config/sources.json` stays unchanged.

Trip suffixes, service dates and stop sequences remain intact: BMC can split a trip into records with `:T…` suffixes. Neither a train number nor stripping those suffixes proves equivalence. IDs absent from a newer source cannot be promised continuity through heuristic matching. The normalized real-time companion changes only trip/route/stop namespace prefixes, preserving entity IDs, timestamps, relationships, signed delays and unknown protobuf fields. It is the only BMC feed advertised with the existing LC `tripTemplate`; a raw prefixed trip ID would produce a different IRI.

On 7 December 2026 the downloaded BMC archive had 50,141 trips and 920 routes. The three-day build validated 146,080 connections, 639 station stops and 1,545 platforms. A sampled BMC snapshot had 614 updates; 583 raw trip IDs occurred in that static archive and the same 583 resolved after normalization. The other 31 were absent in the source archive, not repaired by guessing identities.
