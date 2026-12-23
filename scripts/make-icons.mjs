// Draws the app icons from the Lumina mark. Run it again only when the mark changes: node scripts/make-icons.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const OUT = new URL("../packages/ui/public/", import.meta.url).pathname;
const mark = (gate, bars, top) => `<polygon fill="${gate}" points="274,169 345,210 345,323 274,283 151,356 149,644 3,644 3,611 51,611 51,302"/><rect fill="${bars}" x="306" y="414" width="39" height="230"/><rect fill="${bars}" x="241" y="494" width="39" height="150"/><rect fill="${bars}" x="175" y="558" width="39" height="86"/><polygon fill="${top}" points="370,127 409,102 409,644 370,644"/><polygon fill="${top}" points="435,25 473,2 473,286 496,302 496,612 544,612 544,644 435,644"/>`;
/** `fill`: how much of the square the mark takes; a maskable icon keeps it inside the middle 80% */
const svg = ({ size, fill, bg, round = 0, colours }) => {
  const h = size * fill, s = h / 648, w = 548 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${bg ? `<rect width="${size}" height="${size}" rx="${size * round}" fill="${bg}"/>` : ""}<g transform="translate(${(size - w) / 2} ${(size - h) / 2}) scale(${s})">${mark(...colours)}</g></svg>`;
};
const COLOUR = ["#5a74c4", "#f49437", "#fab14c"], WHITE = ["#fff", "#fff", "#fff"], NIGHT = "#141a2e";
const icons = {
  "icon-192.png": { size: 192, fill: 0.68, bg: NIGHT, round: 0.2, colours: COLOUR }, "icon-512.png": { size: 512, fill: 0.68, bg: NIGHT, round: 0.2, colours: COLOUR },
  "icon-maskable-512.png": { size: 512, fill: 0.52, bg: NIGHT, colours: COLOUR }, "apple-touch-icon.png": { size: 180, fill: 0.62, bg: NIGHT, colours: COLOUR },
  "badge-96.png": { size: 96, fill: 0.86, bg: null, colours: WHITE },
};
const b = await chromium.launch({ args: ["--no-sandbox"] });
for (const [name, o] of Object.entries(icons)) {
  const p = await b.newPage({ viewport: { width: o.size, height: o.size } });
  await p.setContent(`<body style="margin:0;background:transparent">${svg(o)}</body>`);
  await p.screenshot({ path: OUT + name, omitBackground: true });
  await p.close();
}
await b.close();
console.log(Object.keys(icons).join(", "));
