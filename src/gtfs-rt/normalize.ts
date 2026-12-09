// Rewrite only identifier fields in TripUpdates. Copy every other wire field verbatim, including unknown
// protobuf extensions, signed delays, entity IDs and trip suffixes. The raw BMC snapshot is also published.
type Rule = Uint8Array | { [field: number]: Rule };
const encoder = new TextEncoder();
const descriptor: Rule = { 1: encoder.encode('gt:nmbssncb:'), 5: encoder.encode('gr:nmbssncb:') };
const rules: Rule = { 2: { 3: { 1: descriptor, 2: { 4: encoder.encode('gs:nmbssncb:') }, 6: { 1: encoder.encode('gt:nmbssncb:') } } } };

function varint(value: number): Uint8Array {
  const bytes = [];
  do { bytes.push((value % 128) | (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value);
  return Uint8Array.from(bytes);
}

/** Collect wire edits, then copy once. Rebuilding each nested message is too expensive for cron CPU budgets. */
export function normalizeBmcTripUpdates(bytes: Uint8Array): Uint8Array {
  const edits: { start: number; end: number; value: Uint8Array }[] = [];
  const empty = new Uint8Array();
  const visit = (start: number, end: number, fields: Exclude<Rule, Uint8Array>): number => {
    let position = start;
    let removed = 0;
    const read = () => {
      let value = 0;
      for (let i = 0; i < 10; i++) {
        if (position >= end) throw new Error('Truncated protobuf varint');
        const byte = bytes[position++]!;
        value += (byte & 127) * 2 ** (7 * i);
        if (!(byte & 128)) return value;
      }
      throw new Error('Protobuf varint is too long');
    };
    while (position < end) {
      const tag = read();
      const field = Math.floor(tag / 8);
      const wire = tag % 8;
      if (!field) throw new Error('Invalid protobuf field');
      if (wire === 2) {
        const lengthStart = position;
        const length = read();
        const contentStart = position;
        if (!Number.isSafeInteger(length) || position + length > end) throw new Error('Protobuf field exceeds the message');
        position += length;
        const rule = fields[field];
        let delta = 0;
        if (rule instanceof Uint8Array) {
          if (length >= rule.length && rule.every((byte, i) => byte === bytes[contentStart + i])) {
            if (length === rule.length) throw new Error('Empty normalized GTFS-RT identifier');
            edits.push({ start: contentStart, end: contentStart + rule.length, value: empty });
            delta = rule.length;
          }
        } else if (rule) delta = visit(contentStart, position, rule);
        if (delta) {
          const nextLength = varint(length - delta);
          edits.push({ start: lengthStart, end: contentStart, value: nextLength });
          removed += delta + contentStart - lengthStart - nextLength.length;
        }
      } else if (wire === 0) read(); // Signed int64 values are copied, never interpreted.
      else if (wire === 1) position += 8;
      else if (wire === 5) position += 4;
      else throw new Error(`Unsupported protobuf wire type ${wire}`);
      if (position > end) throw new Error('Protobuf field exceeds the message');
    }
    return removed;
  };
  const removed = visit(0, bytes.length, rules as Exclude<Rule, Uint8Array>);
  if (!removed) return bytes;
  const result = new Uint8Array(bytes.length - removed);
  let from = 0;
  let to = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    result.set(bytes.subarray(from, edit.start), to);
    to += edit.start - from;
    result.set(edit.value, to);
    to += edit.value.length;
    from = edit.end;
  }
  result.set(bytes.subarray(from), to);
  return result;
}
