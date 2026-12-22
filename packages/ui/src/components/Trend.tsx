/** How a drive's error counts moved since Lumina first read them (see countHistory in the SDK). */
export interface CountTrend {
  since: number;
  rise: Record<string, { from: number; to: number }> | null;
  riseAt: number | null;
  points: { t: number; c: Record<string, number> }[];
}

const day = (t: number) => new Date(t).toLocaleDateString([], { day: "numeric", month: "short" });

/** "+5 this week" under a count that is growing; hovering lists every change with its date. */
export function Rise({ trend, name }: { trend: CountTrend | null | undefined; name: string }) {
  const r = trend?.rise?.[name];
  if (!trend || !r) return null;
  const steps = trend.points.filter((p, i) => p.c[name] !== undefined && (i === 0 || p.c[name] !== trend.points[i - 1].c[name])).map((p) => `${day(p.t)}: ${p.c[name].toLocaleString()}`);
  return <div className="sub warn" title={steps.join("\n")}>+{(r.to - r.from).toLocaleString()} this week</div>;
}

/** The oldest first reading among these drives: counts are only compared from then on. */
export const watchedSince = (trends: (CountTrend | null | undefined)[]): string | null => {
  const t = trends.flatMap((x) => (x ? [x.since] : []));
  return t.length ? day(Math.min(...t)) : null;
};
