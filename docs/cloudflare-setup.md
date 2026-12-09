# Cloudflare setup for the GTFS-RT publisher

The cron-only Worker [src/gtfs-rt/](../src/gtfs-rt/) polls both the original HAFAS and BMC NMBS/SNCB TripUpdates every 30 seconds. Clients read latest snapshots from R2 through `cdn.routableconnections.com`.

| R2 key | Content |
| --- | --- |
| `realtime/sncb/gtfs-rt/trip-updates.pb` | Existing HAFAS feed, untouched |
| `realtime/sncb/bmc/gtfs-rt/trip-updates.pb` | BMC feed, untouched |
| `realtime/sncb/bmc/gtfs-rt/trip-updates-irail.pb` | BMC with known trip/route/stop namespaces removed; joins the stable timetable IRIs |

Both configured endpoints are public and need no key. The BMC request must include `?format=protobuf`. An optional `BMC_GTFS_RT_TOKEN` secret is sent only to BMC, using `bmc-partner-key`; the original feed's optional token remains separate. Redirects are never followed.

## Migration rollout

1. Deploy [wrangler.worker.jsonc](../wrangler.worker.jsonc) with the existing **Deploy GTFS-RT publisher** workflow. Its verification checks all three objects after the first cron run. The existing `/realtime/sncb/` cache rule covers the BMC paths too.
2. Run `npm run check:realtime:live`. All feeds must be fresh, full protobuf snapshots with CORS. Confirm edge cache hits in production.
3. Remove any `SNCB_GTFS_URL` repository-variable override, or set it to `https://gtfs.flatturtle.cloud/sncb-nmbs/_latest/sncb-nmbs-gtfs.zip`. A manual `gtfs_url` workflow input also overrides the default.
4. Run **Publish planned data**. The default archive and manifest now use BMC. Before building, the workflow checks the configured real-time URL with `--configured --strict`; a missing or stale feed fails publication and preserves the previous Pages deployment.
5. Check the release's `diagnostics.identityNormalization`, raw aliases and measured size. Retained immutable releases and the old HAFAS URL keep their existing identifiers/content contracts.

No Cloudflare plan change is automated. The compatible companion adds CPU work: validate the actual Worker CPU usage before production acceptance. Local conversion timing does not prove that the free plan's per-invocation CPU budget is sufficient.

## One-time setup in Cloudflare (dashboard)

1. **R2 → Create bucket** named `irail-cdn-data` (or change `bucket_name` in [wrangler.worker.jsonc](../wrangler.worker.jsonc)). Choose a European location hint. R2 may ask for a payment method at activation; usage within the free quota is not charged.
2. **Bucket → Settings → Custom Domains → Connect domain** `cdn.routableconnections.com` (the zone must be in the same Cloudflare account; the DNS record and certificate are created for you). Leave the `r2.dev` public URL **disabled**.
3. **Bucket → Settings → CORS policy**, so browsers can read the feed:
   ```json
   [{ "AllowedOrigins": ["*"], "AllowedMethods": ["GET", "HEAD"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag", "Content-Length"], "MaxAgeSeconds": 3600 }]
   ```
4. **Caching → Cache Rules → Create rule**: *When* hostname equals `cdn.routableconnections.com` and URI path starts with `/realtime/sncb/`; *Then* cache eligibility **Eligible for cache**, Edge TTL **Use cache-control header if present, bypass cache if not**, Browser TTL **Respect origin**. Without a rule Cloudflare does not cache `.pb` files, and every poll would read R2. The objects carry `Cache-Control: public, max-age=15`.

## One-time setup in GitHub

1. **Cloudflare → My Profile → API Tokens → Create Custom Token** with *Account · Workers Scripts · Edit* and *Account · Workers R2 Storage · Edit*, limited to your account. No zone permissions are needed.
2. **GitHub → repository → Settings → Environments → New environment `cloudflare`**, then add
   * secret `CLOUDFLARE_API_TOKEN` — the token above;
   * variable `CLOUDFLARE_ACCOUNT_ID` — your account ID (Cloudflare dashboard → Workers & Pages → right-hand sidebar). It is not secret.
3. Run **Actions → Deploy GTFS-RT publisher → Run workflow** (it also runs on pushes to `src/gtfs-rt/**`). The job summary of its last step shows the live check.

## Verify

```sh
npm run check:realtime:live     # or: node scripts/check-realtime.mjs https://cdn.routableconnections.com --all --strict
curl -sI https://cdn.routableconnections.com/realtime/sncb/gtfs-rt/trip-updates.pb   # cf-cache-status, content-type, cache-control
```

Wait about a minute after the first deploy. The Cloudflare dashboard (Workers → `irail-gtfs-rt` → Logs) shows one `{"event":"gtfs-rt",…}` line per poll: `published`, `unchanged` (the upstream had not refreshed yet) or an error.

The configured BMC companion is linked from `manifest.jsonld` (`realtime[]` with the existing `tripTemplate`, verified by the converter against every canonical trip IRI). Raw BMC IDs contain a namespace that the template cannot remove, so the raw endpoint is documented separately.

## Resource budget

| Resource | Use | Free limit |
| --- | --- | --- |
| Worker invocations | 1,440/day (one cron per minute) | 100,000/day |
| Upstream fetches | 5,760/day, 4 per invocation | 50 subrequests per invocation |
| Worker CPU | HAFAS header check plus BMC identifier normalization; measure on Workers | 10 ms per invocation |
| R2 writes | up to 8,640/day (three latest objects) ≈ 259,200/month | 1,000,000/month |
| R2 reads by the Worker | 8,640/day (one metadata check per object per poll) ≈ 259,200/month | 10,000,000/month |
| R2 storage | three objects (about 1 MB total in the sampled feeds), overwritten | 10 GB |
| Reads and egress | served from the edge cache; R2 egress is free | — |

Limits checked on 7 December 2026: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [R2 pricing](https://developers.cloudflare.com/r2/pricing/). R2 free quotas apply to Standard storage. Two things to watch on the first days: that every cron run really performs its second poll after about 30 s (a Worker may not be kept alive that long on the free plan; if it is not, switch the loop to a Durable Object alarm), and that `cf-cache-status` becomes `HIT`, which keeps R2 reads far below the 10 million/month limit.

## Operating notes

* **Stop or pause:** set `GTFS_RT_URL` and/or `BMC_GTFS_RT_URL` to `""` in `wrangler.worker.jsonc` and redeploy, or delete the Worker. The last objects stay in the bucket.
* **Different upstream or a token-protected mirror:** change `GTFS_RT_URL`; for a credential run `npx wrangler secret put GTFS_RT_TOKEN --config wrangler.worker.jsonc` (and set `GTFS_RT_TOKEN_HEADER` if the header is not `x-rt-token`). Redirects are never followed, so the credential cannot be replayed to another host.
* **What is validated before publishing:** HTTPS, HTTP 200, complete download (length and protobuf framing), GTFS-RT version, full-dataset incrementality, a timestamp that is not in the future and not older than the published one. A failure leaves the previous snapshot in place.
* **Local test:** `npm run check:realtime` (no Cloudflare needed). To run the Worker locally against a local R2 emulation use `npx wrangler dev --test-scheduled --config wrangler.worker.jsonc` and trigger it with `curl 'http://localhost:8787/cdn-cgi/handler/scheduled'`; put a credential for a protected mirror in an untracked `.dev.vars`.
* **Provenance:** NMBS/SNCB real-time data via Belgian Mobility, CC BY 4.0. Each feed keeps its latest snapshot; attribution is recorded in `irail.json` (source `gtfs-rt`) once it is linked from the manifest, and in this documentation.
