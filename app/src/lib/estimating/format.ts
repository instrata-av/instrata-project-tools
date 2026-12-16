// Display helpers for the estimate.
export const money = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const pct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n.toFixed(2)}%`);

/**
 * Labor time typed as hours or minutes (no seconds): "1h 30m", "1h30", "90m",
 * "90 min", "1.5", "1:30", "2 hrs". Returns hours rounded to the minute, or
 * null when it can't be read. A bare number is hours.
 */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/,/g, '.');
  if (s === '') return null;
  let minutes: number | null = null;
  const colon = s.match(/^(\d+):([0-5]?\d)$/);
  const hm = s.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:rs?|ours?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?)?$/);
  if (colon) minutes = Number(colon[1]) * 60 + Number(colon[2]);
  else if (/^\d+(?:\.\d+)?$/.test(s)) minutes = Number(s) * 60;
  else if (/^\d+h(\d+)$/.test(s)) { const [, h, m] = s.match(/^(\d+)h(\d+)$/)!; minutes = Number(h) * 60 + Number(m); }
  else if (hm && (hm[1] || hm[2])) minutes = Number(hm[1] ?? 0) * 60 + Number(hm[2] ?? 0);
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return null;
  return Math.round(minutes) / 60;
}

/** Hours shown as "6h", "1h 30m", "45m" (whole minutes). */
export function formatDuration(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return '';
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60), m = total % 60;
  if (h === 0 && m === 0) return '0h';
  return [h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ');
}
