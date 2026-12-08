/**
 * On a phone, wide tables become one block per row (see `table.stacked` in styles.css), each value labelled with its column.
 * Every table with four or more columns gets this, so no page needs sideways scrolling; `data-nostack` opts a table out.
 * Labels are taken from the table's own headings, so new tables need nothing extra.
 */
function label(table: HTMLTableElement) {
  const heads = [...table.querySelectorAll<HTMLTableCellElement>(":scope > thead > tr:last-child > th")];
  if (heads.length < 4) return;
  table.classList.add("stacked");
  const names: string[] = [];
  for (const th of heads) { const n = th.textContent?.trim() ?? ""; for (let k = 0; k < (th.colSpan || 1); k++) names.push(n); }
  for (const row of table.querySelectorAll<HTMLTableRowElement>(":scope > tbody > tr")) {
    let col = 0;
    for (const td of row.cells) {
      const n = names[col];
      if (n && !td.hasAttribute("data-label") && td.colSpan === 1) td.setAttribute("data-label", n);
      col += td.colSpan || 1;
    }
  }
}

export function autoStackTables() {
  let queued = false;
  const run = () => {
    queued = false;
    for (const t of document.querySelectorAll<HTMLTableElement>("table:not([data-nostack])")) label(t);
  };
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  later();
}
