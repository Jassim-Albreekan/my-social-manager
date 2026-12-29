// Dates and time zones for publish times.
export function calendarZone(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 100 || /^[+-]/.test(value)) {
    throw new Error('Use a named time zone such as Asia/Riyadh.');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw new Error(`Unknown time zone ${value}.`);
  }
  return value;
}

export function publishDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Use a publish date in YYYY-MM-DD format.');
  try {
    return Temporal.PlainDate.from(value).toString();
  } catch {
    throw new Error('Choose a valid publish date.');
  }
}

export function utcTime(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new Error(`${label} must include its time zone.`);
  }
  try {
    return new Date(Temporal.Instant.from(value).epochMilliseconds).toISOString();
  } catch {
    throw new Error(`Choose a valid ${label.toLowerCase()}.`);
  }
}

/** Converts a local time to UTC. When the clocks change, a time that is skipped or happens twice is refused. */
export function localTimeToUtc(date: string, time: string, zone: string) {
  try {
    const local = Temporal.PlainDateTime.from(`${date}T${time}`);
    const instant = local.toZonedDateTime(zone, { disambiguation: 'reject' }).toInstant();
    return new Date(instant.epochMilliseconds).toISOString();
  } catch {
    throw new Error(`Choose an explicit publish time for ${date} ${time} in ${zone}.`);
  }
}
