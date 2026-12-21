#!/usr/bin/env node
/**
 * Web Console compliance, anti-AI-slop, a11y, zero-secret & live Finney data verification suite.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '..', 'web', 'dist');

const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(DIST, 'styles.css'), 'utf8');
const appJs = fs.readFileSync(path.join(DIST, 'app.js'), 'utf8');
const snap = JSON.parse(fs.readFileSync(path.join(DIST, 'finney_snapshot.json'), 'utf8'));

// Anti-AI-slop UI checks
assert.ok(css.includes('--bg-canvas: #ffffff'), 'Pure #ffffff canvas required');
assert.ok(!/linear-gradient|radial-gradient/i.test(css), 'Forbidden CSS gradient');
assert.ok(!/backdrop-filter/i.test(css), 'Forbidden backdrop-filter');
assert.ok(!/box-shadow\s*:/i.test(css), 'Forbidden box-shadow');
assert.ok(!/innerHTML\s*=/i.test(appJs), 'Forbidden innerHTML sink in app.js');

// Modern web guidance & tab occlusion checks
assert.ok(html.includes('focusgroup="tablist nomemory"'), 'Missing focusgroup tablist');
assert.ok(html.includes('hidden="until-found"'), 'Missing hidden="until-found" panels');
assert.ok(html.includes('role="region"'), 'Missing role="region"');
assert.ok(css.includes('container-type: inline-size'), 'Missing container-type query');
assert.ok(css.includes('pointer-events: none;'), 'Missing hidden tabpanel pointer-events guard');
assert.ok(/styles\.css\?v=[0-9a-f]{8}/.test(html), 'Missing cache-busted styles.css hash');

// Verify bundled browser ES modules import cleanly & snapshot is real Finney Mainnet
const rpcMod = await import(new URL('../web/dist/src/rpc.mjs', import.meta.url));
const status = await rpcMod.fetchChainStatus();
assert.equal(status.specName, 'node-subtensor');
assert.ok(status.blockNumber > 9_000_000);
assert.ok(snap.networkTotals.activeSubnets >= 60);
assert.ok(snap.featuredAudits['1']?.healthScore >= 0);

console.log(
  JSON.stringify(
    {
      ok: true,
      antiAiUiChecks: 'PASS',
      a11yAndOcclusionChecks: 'PASS',
      liveFinneyBlock: status.blockNumber,
      snapshotActiveSubnets: snap.networkTotals.activeSubnets,
      sn1Grade: `${snap.featuredAudits['1'].grade} (${snap.featuredAudits['1'].healthScore}/100)`,
    },
    null,
    2,
  ),
);
