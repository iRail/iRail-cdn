export interface Env {
  /** R2 bucket served publicly on the custom domain. */
  DATA: R2Bucket;
  /** Upstream GTFS-RT TripUpdates feed (HTTPS). Empty disables collection. */
  GTFS_RT_URL?: string;
  /** Optional credential for token-protected mirrors; the open hafas feed needs none. */
  GTFS_RT_TOKEN?: string;
  GTFS_RT_TOKEN_HEADER?: string;
  /** BMC TripUpdates, collected alongside the original HAFAS feed. Empty disables BMC collection. */
  BMC_GTFS_RT_URL?: string;
  BMC_GTFS_RT_TOKEN?: string;
  /** Internal collection targets; production BMC paths are set by collectMinute. */
  GTFS_RT_KEY?: string;
  GTFS_RT_NORMALIZED_KEY?: string;
}
