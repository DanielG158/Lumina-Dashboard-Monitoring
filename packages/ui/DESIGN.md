---
name: Lumina
description: A homelab status wall set as a design annual's plate section; measured, captioned and signed.
colors:
  paper: "#f5f4f6"
  paper-warm: "#faf6f5"
  paper-cool: "#eef3ef"
  plate: "#fbfbfc"
  plate-2: "#efeef1"
  hairline: "#c9c7c4"
  rule: "#16181a"
  ink: "#16181a"
  muted-ink: "#5b5d61"
  indigo-accent: "#4a4fb8"
  on-accent: "#ffffff"
  seal: "#dcddf3"
  seal-ink: "#2d3070"
  ok-ink: "#2a7342"
  warn-ink: "#925c00"
  bad-ink: "#b8301c"
  on-ink: "#f5f4f6"
  press-stock: "#141518"
  press-stock-warm: "#18161a"
  press-stock-cool: "#121716"
  press-plate: "#1a1b1f"
  press-plate-2: "#222328"
  press-hairline: "#3a3b40"
  press-ink: "#ecebe7"
  press-muted-ink: "#a3a29e"
  press-accent: "#aeb2f4"
  press-on-accent: "#15162a"
  press-seal: "#34366a"
  press-seal-ink: "#dcddf3"
  press-ok: "#62c98d"
  press-warn: "#e9b04c"
  press-bad: "#f2705c"
  press-on-ink: "#141518"
typography:
  display:
    fontFamily: "Hanken Grotesk, Helvetica Neue, Arial, sans-serif"
    fontSize: "min(4em, 6rem)"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Hanken Grotesk, Helvetica Neue, Arial, sans-serif"
    fontSize: "clamp(30px, 3.2vw, 46px)"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.02em"
  figure:
    fontFamily: "Hanken Grotesk, Helvetica Neue, Arial, sans-serif"
    fontSize: "2.1em"
    fontWeight: 400
    lineHeight: 1.05
    letterSpacing: "-0.025em"
    fontFeature: "\"tnum\" 1"
  title:
    fontFamily: "Hanken Grotesk, Helvetica Neue, Arial, sans-serif"
    fontSize: "17px"
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: "-0.005em"
  body:
    fontFamily: "Hanken Grotesk, Helvetica Neue, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\" 1"
  label:
    fontFamily: "Fragment Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "10.5px"
    fontWeight: 400
    letterSpacing: "0.12em"
rounded:
  none: "0"
spacing:
  xs: "6px"
  sm: "8px"
  md: "14px"
  lg: "18px"
  xl: "22px"
  gutter: "28px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "6px 13px"
  button-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    rounded: "{rounded.none}"
    padding: "6px 13px"
  button-primary-hover:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.bad-ink}"
    rounded: "{rounded.none}"
    padding: "6px 13px"
  nav-tab:
    backgroundColor: "transparent"
    textColor: "{colors.muted-ink}"
    typography: "{typography.label}"
    padding: "10px 11px 8px"
  nav-tab-on:
    textColor: "{colors.ink}"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.muted-ink}"
    rounded: "{rounded.none}"
    padding: "4px 11px"
  chip-on:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
  field:
    backgroundColor: "{colors.plate}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "8px 10px"
  plate:
    backgroundColor: "{colors.plate}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "18px 20px"
  kpi-plate:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.figure}"
    padding: "0.55em 1em 0.65em"
  tag:
    backgroundColor: "transparent"
    textColor: "{colors.muted-ink}"
    typography: "{typography.label}"
    padding: "2px 6px"
  seal:
    backgroundColor: "{colors.seal}"
    textColor: "{colors.seal-ink}"
    size: "7em"
---

# Design System: Lumina

## Overview

**Creative North Star: "The Plate Section"**

Lumina is set like the plate section of a design annual. Every device and panel is a plate: a square, unshadowed panel ruled by 1px hairlines on uncoated near-white stock, with a circled registration crosshair at its top-left and bottom-right corners. One grotesque (Hanken Grotesk) carries headings, sentences and figures; a mono face (Fragment Mono) appears only where something is measured or captioned, always in small spaced capitals. The Overview opens on a plain-language headline sentence set large at weight 400, with a plain 24-hour clock and the full date at its right.

Dark mode is the same sheet reverse-printed: "Dark press" keeps every rule, swapping stock for charcoal and ink for warm off-white. Catppuccin and Nord are alternate presses on the same structure. The page background is never flat: two faint radial drifts, warm at the top-left and cool at the bottom-right, sit over the stock.

Status is printed, not lit. Red, amber and green inks appear as words, full outlines, tinted plate fills and the shape of the status mark; there is no coloured side stripe, no glow and no rounded card anywhere.

**Key Characteristics:**
- Square corners everywhere (radius 0); 1px hairlines do the structural work.
- Registration crosshairs on two corners of every free-standing plate.
- Hanken Grotesk for display, body and numbers, light-handed weights (400 for display and figures, 500 for titles).
- Fragment Mono caps with 0.12em tracking for captions, tabs, table heads, tags and units only.
- One periwinkle seal as the decorative accent; an indigo ink for links, focus and selection.
- Status carried by colour, shape and words together.
- Shadow reserved for lifted paper: dialogs, popovers, toasts and the stale notice.

## Colors

An uncoated, almost colourless paper with black ink, a single soft periwinkle stamp, and three status inks; the dark press reverses it.

### Primary
- **Press Ink** (ink, rule): text, the strong rule under page titles and table heads, the current tab's underline, primary button fill, chart lines and gauge bars. In light it is near-black; in the dark press warm off-white.
- **Indigo Accent** (indigo-accent; press-accent in dark): interactive ink only. Links, the focus ring (2px outline, 2px offset), the input caret, the maintenance status mark, the highlighted energy bar and the flash outline on a jumped-to plate. A viewer may override it per browser from Settings.

### Secondary
- **Periwinkle Seal** (seal, seal-ink): the fill under sparklines and chart bands, text selection, and the hover wash on rows, KPI plates and chips (seal at 35% over the stock).

### Tertiary (status inks)
- **Fine Green** (ok-ink): running and healthy marks, "all clear" lines.
- **Caution Amber** (warn-ink): degraded and warning marks, warning outlines, amber headline and KPI text, 10% tinted fills.
- **Broken Red** (bad-ink): unreachable and critical marks, the 3px rule under a critical headline, red outlines, 6 to 11% tinted fills, danger buttons, the stale notice border, count badges.

### Neutral
- **Uncoated Stock** (paper, with paper-warm and paper-cool drifts): the page and the sticky top bar.
- **Plate Paper** (plate, plate-2): plate fill (at 55% over the stock), fields, dialogs and popovers; plate-2 is the second surface.
- **Hairline** (hairline): every plate border, row divider, tab-bar rule and KPI separator.
- **Muted Ink** (muted-ink): captions, metadata, inactive tabs, crosshair marks.

### Named Rules
**The One Stamp Rule.** The periwinkle seal colour is the only decorative accent. It appears as chart fills, selection and hover washes; it is never a button fill or a status colour.

**The Printed Status Rule.** A state is always printed in at least two of: its ink colour, its mark shape, and words. Problems tint the whole plate and outline it fully; they never become a stripe down one edge.

## Typography

**Display Font:** Hanken Grotesk (with Helvetica Neue, Arial, sans-serif), bundled variable 100 to 900
**Body Font:** Hanken Grotesk
**Label/Mono Font:** Fragment Mono 400 (with ui-monospace, SFMono-Regular, Menlo, monospace), bundled

**Character:** A calm neo-grotesque used at low weights and tight tracking at large sizes, against a mono that only ever speaks in measured, spaced capitals. The contrast between the two is the whole typographic voice. Tabular figures are on globally.

### Hierarchy
- **Display** (400, min(4em, 6rem), line-height 1, -0.035em): the Overview headline sentence only. Inherits the status ink when warning or critical. Drops to 2.3em on phones.
- **Headline** (400, clamp(30px, 3.2vw, 46px), line-height 1, -0.02em): page titles, sitting on a strong ink rule.
- **Figure** (400, 2.1em, line-height 1.05, -0.025em, tabular): KPI values and big stats; the unit follows in mono caps at about 0.36em, muted.
- **Title** (500, 17px, -0.005em): plate headings; device titles at 19px, dialog titles at 22px, wall panel titles at 1.05em.
- **Body** (400, 14px, line-height 1.45): sentences, rows, summaries. Metadata at 12.5px in muted ink.
- **Label** (Fragment Mono 400, 10 to 12px, 0.12em, uppercase): tabs, table heads, KPI captions, tags, badges, top-bar buttons, segmented controls, the clock and the live indicator.

### Named Rules
**The Measured Caption Rule.** Mono appears only on things that measure or name a measurement: captions, units, IDs, timestamps, axes, table heads, tabs. Sentences, headings and figures are never set in mono.

**The Light Hand Rule.** Display and figures stay at 400; titles at 500; 600 is kept for bold runs and the alert title. Weight is not used for hierarchy where size can do it.

## Layout

A centred sheet up to 1680px wide with a 28px side gutter (16px on phones). A sticky top bar (minimum 64px) carries the mark and site name left, mono tabs in the middle, and clock, live indicator and mono buttons right, with a hairline under it; below 1320px the tabs drop to their own row and scroll sideways.

The Overview is a fit-to-screen column (`100vh`, no scroll above 1000px): headline band, then a ruled row of KPI plates, then a two-column plate grid at 1.55fr / 1fr with the attention panel first in its column. The wall scales everything off one font size, clamp(14px, 0.6vw + 7px, 26px), so every measure is in em; no column shrinks below 14px, it shows less instead. **TV mode is its own layout** for a reader a few metres away: one size, min(1.36vw, 2.42vh), and nothing below 0.92 of it (24px at 1920 × 1080): headline, five figures in one row, then two equal columns, *Needs attention* (with storage and what was fixed lately where there is room) and *Devices*, two lines each, then one, then the fine ones by name. Captions on it are sans, not mono caps: mono caps lose too much height at a distance. An upright screen stacks the columns. Below 1000px the columns stack and the Overview scrolls; below 700px KPIs go two-up. Short screens (under 820px and 700px tall) shed sparklines and tighten gaps to 8px.

Spacing rhythm is small and even: 6 and 8px inside controls, 14px between plates on the wall and inside plate heads, 18px plate padding and bottom margin, 22px under the top bar and page title. Grids of stats share borders (gap 0) so the hairlines read as one ruled table.

Touch: on phones and coarse pointers every button, chip, tab and section head is at least 44px tall.

## Elevation & Depth

Flat by default. Plates sit on the sheet with a hairline border and a 55% plate fill; depth comes from rules, tints and the warm/cool drift in the stock, not from shadow. Only paper that is genuinely lifted off the sheet casts a shadow.

### Shadow Vocabulary
- **Lifted paper** (`box-shadow: 0 18px 48px -12px rgba(22, 24, 26, 0.28)` light; `rgba(0, 0, 0, 0.7)` dark press): dialogs, popovers, toasts, the modal sheet and the stale-data notice.

### Named Rules
**The Lifted Paper Rule.** A shadow means "this sheet is above the page". Plates, KPIs, buttons and rows never cast one; focus and selection are shown with an inset 1px ink ring instead.

## Shapes

Every corner is square (radius 0): plates, buttons, fields, chips, tags, badges, bars, dialogs and swatches. The only round forms are the "fine" status dot and the registration crosshair circles. Free-standing plates carry a 15px crosshair (a 1px cross through a ring of about 9px) centred on their top-left and bottom-right corners, in muted ink at 85%; plates nested in notices, remote-device lists and modal sheets drop them.

Status marks are 9px shapes: a circle for fine, a diamond (square rotated 45 degrees) for warning, a square for broken, an outlined circle for unknown or disabled, an indigo circle for maintenance.

## Components

### Buttons
Square, ruled and standard; the hover inverts.
- **Shape:** square corners (0), 1px ink border, padding 6px 13px; small 4px 10px at 12px; icon 3px 8px.
- **Default:** transparent with ink text; hover fills with ink and on-ink text.
- **Primary:** filled with ink, weight 500; hover empties to transparent with ink text.
- **Danger:** red text and border; hover fills red. Solid danger is red-filled at weight 600 and empties on hover.
- **Top-bar buttons:** mono caps at 10.5px, hairline border that darkens to ink on hover; Sign in is primary.
- **Transition:** background and colour at 0.12s ease. Disabled at 45% opacity with no hover.

### Chips and segmented controls
- **Chip:** transparent, hairline border, muted text, square; hover darkens border and text to ink; selected fills with ink.
- **Segmented:** a single ink-ruled box of mono caps buttons split by hairlines; the selected segment fills with ink.

### Plates
- **Corner Style:** square (0), with registration crosshairs on two corners.
- **Background:** plate paper at 55% over the stock.
- **Shadow Strategy:** none (see Elevation).
- **Border:** 1px hairline; a degraded device plate takes an amber border, an unreachable one a red border and a 6% red fill, a disabled one drops to 75% opacity.
- **Internal Padding:** 18px 20px (16px 14px on phones); wall plates 0.7em 0.9em with a hairline under the title and mono meta at the right.

### KPI plates
A ruled row of count plates with zero gap, separated by hairlines. Figure first, mono caption under it, an optional two-line muted sub and a sparkline. Hover washes with the seal. Warning and critical plates tint the whole cell (10% amber, 11% red) and print figure and caption in the status ink.

### Inputs / Fields
- **Style:** plate fill, 1px hairline border, square, padding 8px 10px.
- **Focus:** border goes to ink plus an inset 1px ink ring; no glow.
- **Error:** red text below at 13px.

### Navigation
Mono caps tabs at 11.5px with 0.12em tracking, muted by default, ink on hover. The current tab is ink with a 2px ink underline. Tab icons are hidden. Alert counts sit in a small square red badge.

On a phone (up to 700px) the top is one slim row (mark, live dot, search, Display) and the pages are a bar at the bottom: Overview, Devices, Alerts, Summary and *More*, each an icon over a 9.5px mono caption, at least 44px high, the current one ink with a 3px rule at the bar's top edge. *More* is a sheet from the bottom with the other pages; when one of those is open, the last tab carries its name. Chips that filter a page become one row to swipe through.

### Rows and tables
Table heads in mono caps over a strong ink rule; cells divided by hairlines; numbers right-aligned and tabular. Row hover is a 35% seal wash. On phones, tables marked stacked turn into wrapped rows with mono captions. Alert rows that are critical or warning get a tinted fill and an inset 1px outline in the status ink.

### Clock
At the right of the Overview headline: the time in 24-hour form (HH:MM) at 2.6em (3em on TV), weight 400, tabular figures, with the full date ("Wednesday 9 December 2026") in muted sans under it. When the app marks data stale the time greys and the red-bordered notice states it in words. It is hidden on phones, which show their own clock.

### Headline band
The status sentence at display size beside its status mark and the clock, with a muted sans sub-line beneath and a hairline rule under the band. Warning and critical headlines print in the status ink and thicken the rule to 3px in that ink.

### Charts
- Drawn in real pixels (`components/plot.tsx`): text stays 11px mono and lines stay 1.5px on any screen. Never scale an SVG with text in it.
- One or two lines, never more. The first is Press Ink. The second, for pairs that belong together (in and out, down and up), is `--line-2`, a periwinkle step per theme that stays apart from ink for colour-blind readers; two lines always have a legend with their current values. Status inks are never used for a line.
- The lowest and highest of each stretch are a seal-coloured band behind a single line. A limit is a dashed hairline with its name.
- Axes: about four round values, hairline grid, times on whole hours, days or months. A line stops where readings are missing.
- Every chart answers the pointer and the arrow keys with a small paper card: time first, then the values.
- Amounts per day or hour are bars of at most 24px in ink; what is still to come is an outline.
- A small trend line on a tile has a minimum span (6 °C, 10%), so a calm reading looks calm.

### Finder
A sheet of paper over the page (Ctrl K): one input without a box, a hairline, rows of 36px (44px on touch) with the kind in mono caps at the right. The chosen row has a seal wash. Actions appear only when their verb is typed, and none that stops something.

### Time limits
- In a VM's details: the state as one line, what comes next in muted text under it, then the buttons. In the list a tag says the same in two or three words; it is amber only when somebody has to do something.
- One step at a time: while something is missing (a role in Proxmox), the dialog shows only that, in an amber outline with a 6% tint: what is allowed and what is not (mark and word), the commands wrapped so that all of them can be read, *Copy* and *Check again*. The form comes after it.
- A tick box is followed by one muted line that says who does it. In amber, that line says what is in the way, and a small button opens the steps in the same outline as above. A right that allows more than it is needed for says so, before the commands.
- Before anything is saved, the dates it leads to stand in one sentence between two rules, and under the owner's address who gets which mail. Opened again, the time stays as it is until another one is chosen.

### Plain words
Two places speak in sentences instead of figures: *In short* on the Summary page and *Worth doing* on Maintenance.
- *In short*: the headline of the period over a 2px rule in its status ink, then short lists in up to three columns; a line is text, a small note under it, and at most one value at the right.
- *Worth doing*: one line each, opened by a click. The reason comes before the instruction. Only the heaviest kind has an amber tag; nothing here is red, because nothing here is broken.

## Do's and Don'ts

### Do:
- **Do** keep every corner square (0) and let 1px hairlines carry structure.
- **Do** put registration crosshairs on the top-left and bottom-right corners of free-standing plates.
- **Do** print status in colour, mark shape (circle, diamond, square) and words together.
- **Do** tint and fully outline a plate or row in trouble (6 to 11% fill of the status ink).
- **Do** set sentences, headings and figures in Hanken Grotesk at 400 or 500, and keep Fragment Mono caps for captions, units, tabs and table heads.
- **Do** use ink fill for primary and selected states, with the hover inverting to transparent.
- **Do** size wall and TV content in em off the single clamped wall font size.

### Don't:
- **Don't** round corners or use rounded cards.
- **Don't** mark status with a coloured stripe down one side of a plate.
- **Don't** add shadows to plates, KPIs, buttons or rows; shadow is for dialogs, popovers, toasts and the stale notice only.
- **Don't** set body sentences, headings or numbers in the mono face.
- **Don't** use the seal colour as a button fill or a status colour, or introduce a second decorative accent.
- **Don't** rely on colour alone for any state.
