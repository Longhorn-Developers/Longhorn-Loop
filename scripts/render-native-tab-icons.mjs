// Rasterizes the tab-bar glyphs into the PNGs the native (Liquid Glass) tab
// bar loads (LOOP-396). Run from the repo root:
//
//   node scripts/render-native-tab-icons.mjs
//
// WHY PNGs AT ALL: NativeTabs hands its icons to UITabBarController, which
// takes a UIImage — an SF Symbol name, an asset-catalog name, or an image
// source. It cannot draw the react-native-svg components the classic bar uses.
// The project has no ios/ folder (CNG), so an asset catalog is out; a bundled
// PNG with renderingMode "template" is what's left, and template mode means
// only the alpha channel matters, so every glyph is painted black here and the
// system tints it (accent when selected, its own grey otherwise).
//
// SOURCE OF TRUTH stays the SVG artwork: assets/images/tab-*.svg for Home,
// Explore, Create and the Profile fallback, and OrgsTabGlyph in
// assets/icons/LhlOrgsIcons.tsx for Orgs (mirrored below — if that glyph is
// redrawn, update ORGS_GLYPH and re-run). Each SVG is a 42-unit artboard with
// the glyph in y 0..18 and its word underneath from y ~26; the crop below keeps
// only the glyph band, because the native bar draws its own label.
//
// RASTERIZER: a headless Chromium (Edge ships with Windows, Chrome elsewhere),
// found via CHROME_PATH or the usual install paths. Nothing in node_modules can
// render SVG paths, and adding sharp/resvg as a dependency for a one-off asset
// export wasn't worth it.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'assets/images/native-tabs');

// The crop window on the 42-unit artboard: a square centred on the glyph band
// (centre y 9). 26 units is wide enough for the Orgs glyph (x 8.5..33.5), the
// widest; the others sit centred in it the way they do on the artboard.
const CROP = { x: 8, y: -4, size: 26 };

// Output size in points. SF Symbols in the iOS 26 tab bar render ~22-24pt tall;
// at 32pt the 18-unit glyph comes out ~22pt, so the custom icons don't look
// undersized next to the system's own metrics.
const POINT_SIZE = 32;
const SCALES = [1, 2, 3];

// OrgsTabGlyph, outline and filled (fill = color when focused).
function orgsGlyph(filled) {
  const fill = filled ? '#000' : 'none';
  const s = 'stroke="#000" stroke-width="1.4"';
  return `
    <circle cx="13.5" cy="6" r="2.4" ${s} fill="${fill}"/>
    <path d="M9.2 15.2c0-2.6 1.9-4.4 4.3-4.4" ${s} stroke-linecap="round" fill="none"/>
    <circle cx="28.5" cy="6" r="2.4" ${s} fill="${fill}"/>
    <path d="M32.8 15.2c0-2.6-1.9-4.4-4.3-4.4" ${s} stroke-linecap="round" fill="none"/>
    <circle cx="21" cy="4.6" r="3" ${s} fill="${fill}"/>
    <path d="M15.6 17.2c0-3.3 2.4-5.6 5.4-5.6s5.4 2.3 5.4 5.6Z" ${s} stroke-linejoin="round" fill="${fill}"/>`;
}

/** Inner markup of an artboard SVG, currentColor painted black. */
function fromAsset(file) {
  const svg = readFileSync(join(ROOT, 'assets/images', file), 'utf8');
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  return inner.replace(/currentColor/g, '#000');
}

const ICONS = {
  home: fromAsset('tab-home.svg'),
  'home-active': fromAsset('tab-home-active.svg'),
  explore: fromAsset('tab-explore.svg'),
  'explore-active': fromAsset('tab-explore-active.svg'),
  orgs: orgsGlyph(false),
  'orgs-active': orgsGlyph(true),
  create: fromAsset('tab-create.svg'),
  'create-active': fromAsset('tab-create-active.svg'),
  profile: fromAsset('tab-profile.svg'),
  'profile-active': fromAsset('tab-profile-active.svg'),
};

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('No Chromium found; set CHROME_PATH.');
  return found;
}

const browser = findBrowser();
const work = join(tmpdir(), `loop-tab-icons-${process.pid}`);
mkdirSync(work, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

for (const [name, inner] of Object.entries(ICONS)) {
  for (const scale of SCALES) {
    const px = POINT_SIZE * scale;
    const html = `<!doctype html><html><head><style>
      html,body{margin:0;padding:0;background:transparent;overflow:hidden}
      svg{display:block}
    </style></head><body>
      <svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"
        viewBox="${CROP.x} ${CROP.y} ${CROP.size} ${CROP.size}" fill="none">${inner}</svg>
    </body></html>`;
    const htmlPath = join(work, `${name}@${scale}.html`);
    writeFileSync(htmlPath, html);
    const suffix = scale === 1 ? '' : `@${scale}x`;
    const outPath = join(OUT_DIR, `${name}${suffix}.png`);
    execFileSync(browser, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--window-size=${px},${px}`,
      `--screenshot=${outPath}`,
      pathToFileURL(htmlPath).href,
    ]);
    console.log(`wrote ${outPath}`);
  }
}

rmSync(work, { recursive: true, force: true });
