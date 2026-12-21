import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditSubnet, computeGini, computeNakamoto, detectWeightCopying } from '../src/audit.mjs';
import { FINNEY_MAINNET_RPC, fetchAllDynamicSubnets, fetchSubnetNeurons } from '../src/rpc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, '..', 'cli', 'yumaforge.mjs');

test('Gini & Nakamoto mathematical boundaries', () => {
  assert.equal(computeGini([100, 100, 100, 100]), 0);
  assert.ok(Math.abs(computeGini([0, 0, 0, 100]) - 0.75) < 1e-9, 'Zero-earning population must count in Gini');
  assert.ok(computeGini([1, 1, 1, 1000]) > 0.7);
  assert.equal(computeNakamoto([60, 20, 20], 0.51), 1);
  assert.equal(computeNakamoto([30, 30, 20, 20], 0.51), 2);
});

test('detectWeightCopying clusters identical validators and ignores orthogonal validators', () => {
  const neurons = [
    { uid: 0, hotkey: '5A', validatorPermit: true, totalStake: 400, lastUpdate: 1000, weights: [[5, 30000], [6, 20000], [7, 10000], [8, 3000], [9, 2535]] },
    { uid: 1, hotkey: '5B', validatorPermit: true, totalStake: 300, lastUpdate: 1008, weights: [[5, 30000], [6, 20000], [7, 10000], [8, 3000], [9, 2535]] },
    { uid: 2, hotkey: '5C', validatorPermit: true, totalStake: 300, lastUpdate: 1002, weights: [[10, 40000], [11, 15000], [12, 5000], [13, 3000], [14, 2535]] },
  ];
  const res = detectWeightCopying(neurons, { cosineThreshold: 0.985 });
  assert.equal(res.flaggedPairsCount, 1);
  assert.equal(res.clusters.length, 1);
  assert.deepEqual(res.clusters[0].memberUids, [0, 1]);
  assert.equal(res.topPairs[0].likelyLeaderUid, 0);
  assert.ok(Math.abs(res.flaggedStakeSharePct - 70) < 0.01);
});

test('live auditSubnet runs cleanly against Finney Mainnet SN1 and CLI stress-test exits 0', async () => {
  const [dyn, neuronRes] = await Promise.all([
    fetchAllDynamicSubnets(FINNEY_MAINNET_RPC),
    fetchSubnetNeurons(1, FINNEY_MAINNET_RPC),
  ]);
  const sn1 = dyn.subnets.find((s) => s.netuid === 1);
  const report = auditSubnet(sn1, neuronRes.neurons);
  assert.equal(report.netuid, 1);
  assert.ok(report.healthScore >= 0 && report.healthScore <= 100);
  assert.ok(report.decentralization.nakamoto51 >= 1);

  const cliOut = execFileSync(process.execPath, [CLI, 'stress-test', '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(cliOut);
  assert.equal(parsed.scenarios.length, 6);
});
