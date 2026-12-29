/**
 * Phone normalization shared with CareIQ family alert delivery.
 * US 10 digit, 11 digit starting with 1, or +E.164.
 */
export function normalizePhone(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  const d = t.replace(/\D/g, '');
  if (t.startsWith('+') && d.length >= 8 && d.length <= 15) return `+${d}`;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return null;
}
