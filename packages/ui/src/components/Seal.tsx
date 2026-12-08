/**
 * The seal: a round stamp at the top of the Overview that proves the numbers are live.
 * The ring (live, site name, time) turns slowly; the centre carries the date, since the clock is already in the top bar.
 * It turns slowly while fresh data arrives. When the connection is lost or the data is old
 * (the app puts `is-stale` on <body>), the ring stops, greys and reads "STALE DATA".
 * It is decoration for sighted viewers only; the banner and the stale notice say the same in words.
 */
export function Seal({ time, site, day, month }: { time: string; site: string; day: string; month: string }) {
  const ring = (text: string) => `${text} · `.repeat(text.length > 14 ? 1 : 2);
  return (
    <svg className="seal" viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <path id="seal-ring" d="M60,60 m-45,0 a45,45 0 1,1 90,0 a45,45 0 1,1 -90,0" />
      </defs>
      <circle className="seal-disc" cx="60" cy="60" r="58" />
      <circle className="seal-rule" cx="60" cy="60" r="34" />
      <g className="seal-turn">
        <text className="seal-text seal-live"><textPath href="#seal-ring" textLength="279" lengthAdjust="spacing">{ring(`LIVE · ${site} · ${time}`)}</textPath></text>
        <text className="seal-text seal-stale"><textPath href="#seal-ring" textLength="279" lengthAdjust="spacing">{ring("STALE DATA")}</textPath></text>
      </g>
      <text className="seal-time" x="60" y="64" textAnchor="middle">{day}</text>
      <text className="seal-date" x="60" y="80" textAnchor="middle">{month}</text>
    </svg>
  );
}
