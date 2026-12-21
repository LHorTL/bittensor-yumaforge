#!/usr/bin/env node
/**
 * Builds self-contained static GitHub Pages bundle into `web/dist/`
 * with zero bundler bloat and deterministic SHA-256 content-hash cache busting.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const SRC_DIR = path.join(ROOT, 'src');
const DIST_DIR = path.join(WEB_DIR, 'dist');

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST_DIR, 'src'), { recursive: true });

const hashes = {};
for (const f of ['styles.css', 'app.js']) {
  const buf = fs.readFileSync(path.join(WEB_DIR, f));
  hashes[f] = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
  fs.writeFileSync(path.join(DIST_DIR, f), buf);
}

const snapSrc = path.join(WEB_DIR, 'public', 'finney_snapshot.json');
if (!fs.existsSync(snapSrc)) {
  throw new Error(`Missing ${snapSrc}. Run "npm run snapshot:finney" first.`);
}
fs.copyFileSync(snapSrc, path.join(DIST_DIR, 'finney_snapshot.json'));

const demoSrc = path.join(WEB_DIR, 'public', 'yumaforge-demo.mp4');
if (fs.existsSync(demoSrc)) {
  fs.copyFileSync(demoSrc, path.join(DIST_DIR, 'yumaforge-demo.mp4'));
}

for (const mod of ['scale.mjs', 'rpc.mjs', 'yuma.mjs', 'audit.mjs']) {
  fs.copyFileSync(path.join(SRC_DIR, mod), path.join(DIST_DIR, 'src', mod));
}

let html = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
html = html
  .replace('./styles.css', `./styles.css?v=${hashes['styles.css']}`)
  .replace('./app.js', `./app.js?v=${hashes['app.js']}`);
fs.writeFileSync(path.join(DIST_DIR, 'index.html'), html, 'utf8');
fs.writeFileSync(path.join(DIST_DIR, '.nojekyll'), '\n', 'utf8');

console.log(`Built YumaForge static bundle to ${DIST_DIR} (styles=${hashes['styles.css']}, app=${hashes['app.js']})`);
