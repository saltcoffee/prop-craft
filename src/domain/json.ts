/** Serialize JSON data while preserving the sign of negative zero. */
export function stringifyExactJson(value: unknown): string {
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : JSON.stringify(value);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    return `[${items.map(item => (item === undefined || typeof item === 'function' || typeof item === 'symbol' ? 'null' : stringifyExactJson(item))).join(',')}]`;
  }
  const parts: string[] = [];
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
    parts.push(`${JSON.stringify(key)}:${stringifyExactJson(entry)}`);
  }
  return `{${parts.join(',')}}`;
}
