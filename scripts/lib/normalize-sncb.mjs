// Normalize only the observed BMC namespaces in the disposable GTFS copy. Suffixes (including :T…)
// distinguish trips and must survive. Original IDs remain available to enrichment consumers.
import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import { stringify } from 'csv-stringify';

const prefixes = { stop: 'gs:nmbssncb:', trip: 'gt:nmbssncb:', route: 'gr:nmbssncb:', service: 'gc:nmbssncb:' };
export const canonicalSncbId = (kind, value) => {
  if (!value.startsWith(prefixes[kind])) return value;
  const key = value.slice(prefixes[kind].length);
  if (!key) throw new Error(`Empty normalized ${kind} identifier`);
  return key;
};

/** Stream a CSV rewrite, keeping large stop_times tables out of memory. */
export async function rewriteCsv(directory, name, transform) {
  const file = path.join(directory, name);
  const temporary = `${file}.irail.tmp`;
  try {
    let columns;
    await pipeline(createReadStream(file), parse({ bom: true, skip_empty_lines: true, columns: (header) => { columns = header; return header; } }),
      async function* (rows) {
        let outputColumns;
        for await (const input of rows) {
          const row = transform(input);
          if (!outputColumns) { outputColumns = Object.keys(row); yield outputColumns; }
          yield outputColumns.map((column) => row[column] ?? '');
        }
        if (!outputColumns && columns) yield columns; // Keep headers of optional tables with no data rows.
      },
      stringify(), createWriteStream(temporary));
    await rename(temporary, file);
  } catch (error) { await rm(temporary, { force: true }); throw error; }
}

const definitions = { 'stops.txt': ['stop_id'], 'trips.txt': ['trip_id'], 'routes.txt': ['route_id'], 'agency.txt': ['agency_id'], 'calendar.txt': ['service_id'] };
const columnKinds = {
  stop_id: 'stop', parent_station: 'stop', from_stop_id: 'stop', to_stop_id: 'stop',
  trip_id: 'trip', from_trip_id: 'trip', to_trip_id: 'trip',
  route_id: 'route', from_route_id: 'route', to_route_id: 'route', service_id: 'service',
};
const translationKinds = { stops: 'stop', trips: 'trip', routes: 'route', calendar: 'service', calendar_dates: 'service', stop_times: 'trip' };

export async function normalizeSncb(directory) {
  let changed = 0;
  for (const name of (await readdir(directory)).filter((name) => name.endsWith('.txt')).sort()) {
    const seen = new Map((definitions[name] ?? []).map((column) => [column, new Set()]));
    await rewriteCsv(directory, name, (row) => {
      for (const [column, value] of Object.entries(row)) {
        const kind = columnKinds[column];
        // The BMC agency key is an explicit alias of the historical SNCB agency, not a new operator.
        const normalized = kind ? canonicalSncbId(kind, value) : column === 'agency_id' && value === 'nmbssncb' ? 'NMBS/SNCB' : value;
        if (seen.has(column)) {
          const ids = seen.get(column);
          if (ids.has(normalized)) throw new Error(`${name}: identifier collision after normalization: ${normalized}`);
          ids.add(normalized);
          // Keep this column even for unchanged IDs, giving all rows the same CSV columns.
          row[`irail_original_${column}`] ||= value;
        }
        if (normalized !== value) changed++;
        row[column] = normalized;
      }
      if (name === 'translations.txt' && row.record_id && translationKinds[row.table_name]) {
        row.record_id = canonicalSncbId(translationKinds[row.table_name], row.record_id);
      }
      if (name === 'feed_info.txt') {
        for (const key of ['feed_start_date', 'feed_end_date']) if (row[key]) row[key] = row[key].trim();
      }
      return row;
    });
  }
  return { profile: 'sncb-bmc-prefixes-v1', changed };
}
