// The last 30 days, Sun Sep 13 to today, Mon Oct 12. Today's created count
// rises from `today[0]` to `today[1]` on the timeline.
export const today = [27, 30] as const;
export const created = [12, 36, 33, 31, 30, 26, 13, 11, 38, 35, 33, 32, 27, 14, 12, 40, 36, 34, 31, 28, 12, 10, 37, 35, 32, 33, 25, 13, 11];
export const solved = [10, 29, 35, 33, 31, 28, 12, 11, 32, 37, 34, 32, 29, 13, 12, 33, 39, 36, 32, 29, 13, 10, 31, 37, 34, 33, 27, 12, 11, 22];
const start = Date.UTC(2026, 8, 13);
const dayAt = (i: number) => new Date(start + i * 86400_000);
export const md = (i: number) => dayAt(i).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const wmd = (i: number) => dayAt(i).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const createdAt = (k: 0 | 1) => [...created, today[k]];
export const sum = (a: number[]) => a.reduce((n, x) => n + x, 0);
export const totals = [sum(createdAt(0)), sum(createdAt(1))];
export const solvedTotal = sum(solved);
export const avg = totals.map((t) => (t / 30).toFixed(1));
export const busiest = createdAt(1).reduce((m, v, i, a) => (v > a[m] ? i : m), 0);
export const rate = Math.round((solvedTotal / totals[1]) * 100);

/** Monotone cubic path (web/src/components/reports/useSize.ts). */
export function monotone(pts: [number, number][]) {
  const r1 = (n: number) => Math.round(n * 100) / 100;
  const n = pts.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1][0] - pts[i][0]);
    m.push((pts[i + 1][1] - pts[i][1]) / (dx[i] || 1));
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]));
  t.push(m[n - 2]);
  let d = `M${r1(pts[0][0])},${r1(pts[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${r1(pts[i][0] + h)},${r1(pts[i][1] + t[i] * h)} ${r1(pts[i + 1][0] - h)},${r1(pts[i + 1][1] - t[i + 1] * h)} ${r1(pts[i + 1][0])},${r1(pts[i + 1][1])}`;
  }
  return d;
}
