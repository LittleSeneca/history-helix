# History Helix

One rotatable 3D corkscrew through human history.

Time is the coil's angle, expanding from a slender ancient neck into a wide modern funnel. Every
major event fires a leader line into the thread, and the funnel itself weaves together **seven
universal historical thread categories** — **People** (141,799 real biographies: 120,802 historical
and 20,997 living notable figures), **Countries & Empires** (2,783 polities), **Wars & Conflicts**
(3,447 conflicts), **Dynasties & Civilizations** (435 lineages & cultures), **Movements & Religions**
(1,545 religions, art/philosophical/political movements & eras), **Institutions & Alliances** (4,113
international orgs, alliances, universities, orders & companies), and **Pandemics & Crises** (734
pandemics, famines, economic, humanitarian & environmental crises) — all sourced directly from
Wikidata with full provenance.

## Interactive 3D & Filtering

- **3D Orbit & Pan:** Left-drag (or 1-finger drag) orbits the helix in 3D; Right-drag or Shift+drag
  pans; scroll / pinch zooms; `Orbit`/`Pan` and `3D Persp`/`Ortho` toggles plus 5 camera presets
  (`Classic`, `Tunnel`, `Side`, `Top`, `Origin`) live in the bottom-right dock.
- **Universal Thread-Type Filters, 7-Tab Sub-Category Dropdown & Per-Type Color Ranges:** Toggle any
  combination of the 7 thread types in the left rail, click **Only** to solo a single category, or
  open the **bottom-left tabbed category dropdown** to filter any of the 7 thread types into
  Wikidata-derived sub-categories (*People*: World Leaders, Scientists, Artists, Philosophers,
  Writers, Musicians, Military, Religious, Athletes; *Countries*: Empires, Kingdoms, Republics,
  Modern States, Ancient & Medieval; *Wars*: Interstate Wars, Civil Wars, Revolutions, Religious
  Wars, Campaigns; *Dynasties*: Civilizations, Royal Dynasties, Royal Houses, Caliphates, Cultures;
  *Movements*: Religions, Art & Literature, Philosophy, Political, Social & Eras; *Institutions*:
  International Orgs, Alliances, Universities, Orders, Landmark Companies; *Crises*: Pandemics,
  Famines, Economic, Humanitarian, Environmental). Toggle between per-type 16-shade tonal color
  families and the 64-color pastel mosaic.
- **Discrete Line-Anchored Event Dots & Deep Zoom:** Enduring entities and processes that unfold
  over time (people, countries, dynasties, movements, institutions, multi-year wars, and pandemics
  like the Black Death) render strictly as **3D lines** — never dots. Only **~4,000 discrete
  point-in-time events** (inventions, discoveries, masterpieces, battles, treaties, spaceflights,
  and acute disasters like *Printing press* on *Johannes Gutenberg*, *Special & General relativity*
  on *Albert Einstein*, *Sistine Chapel ceiling* on *Michelangelo*, *Mona Lisa* on *Leonardo da
  Vinci*, and *September 11 attacks* & *Apollo 11* on *United States*) appear as dots anchored
  directly onto their parent 3D strand lines. Seismic landmarks appear far out at `1×` overview;
  zooming in (all the way to **`400×`** with a telephoto focal floor) logarithmically blooms
  thousands of smaller discrete dots and illuminates each dot's parent line on hover or click.
- **Live Wikipedia Side Panel & Clickable 3D Threads:** Clicking any discrete event dot, landmark
  label, **or any 3D historical line** (person, country, war, dynasty, movement, institution, or
  crisis) opens a slide-over side panel that resolves the Wikidata QID and loads the live article
  contents, lead image, and section navigation directly from English Wikipedia in the browser (zero
  Wikipedia prose stored locally). Opening a thread also displays clickable **"Events on this
  line"** chips for every discrete milestone anchored to that thread.
- **Unified Search:** Jump directly to any event or historical thread (`Roman Empire`, `World War II`,
  `Tang dynasty`, `Black Death`, notable individuals, etc.).

## Honesty statement

- **Events** are auto-mined from Wikidata — broad, noisy, and Western/modern-skewed. That skew is
  documented, not hidden; a human curation pass is a planned later phase.
- **Population** and **life expectancy** come from Our World in Data (HYDE-backed long-run series),
  with cited anchor points where the series is thin (pre-1500).
- **Strands are sampled lives**, not every human who ever lived. Density is scaled to real
  population, so the bundle is honest about *how many* without drawing *all* of them.
- Every series carries provenance. See **[data/provenance.md](data/provenance.md)** for the full
  source listing, retrieval dates, licenses, transformations, and known gaps.

## Deploy

The app is a static site served from `dist/` via nginx:alpine, deployed on the k3s cluster
behind the existing Traefik Gateway at **[helix.brooks-security.com](https://helix.brooks-security.com)**.

- **Dockerfile:** `deploy/Dockerfile` — multi-stage Node build → nginx:alpine.
- **Kubernetes manifests:** `deploy/k8s/` — Deployment, Service (ClusterIP), HTTPRoute
  (Gateway `kube-system/edge`, `sectionName: web`).
- **CI/CD:** `.github/workflows/ci.yml` (lint + test), `.github/workflows/deploy.yml`
  (build image → push to GHCR).

## Status

Pre-alpha. Built against a phased plan: **[docs/DESIGN.md](docs/DESIGN.md)**.

## Development

```bash
npm install
npm run dev      # vite dev server
npm test         # vitest
npm run build    # static dist/
```

### Accessibility

- **Reduced motion:** respects `prefers-reduced-motion: reduce` — all animations and transitions
  are disabled.
- **Keyboard navigation:** event markers are focusable (Tab), Arrow keys pan, +/- zoom, Enter/Space
  shows event tooltips. The SVG overlay carries an `aria-label` describing keyboard controls.
- **Responsive:** no horizontal overflow at 320 px, tap targets ≥ 64 px on small screens.