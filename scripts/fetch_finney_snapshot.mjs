#!/usr/bin/env node
/**
 * Captures a verified live Bittensor Finney Mainnet snapshot into `web/public/finney_snapshot.json`
 * (used as instant first-paint baseline before the browser refreshes live via CORS RPC).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FINNEY_MAINNET_RPC,
  fetchAllDynamicSubnets,
  fetchChainStatus,
  fetchSubnetNeurons,
} from '../src/rpc.mjs';
import { auditSubnet } from '../src/audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '..', 'web', 'public', 'finney_snapshot.json');

const FEATURED_NETUIDS = [1, 4, 8, 19, 64];

async function main() {
  console.log('Fetching live Bittensor Finney Mainnet snapshot...');
  const [status, dyn] = await Promise.all([
    fetchChainStatus(FINNEY_MAINNET_RPC),
    fetchAllDynamicSubnets(FINNEY_MAINNET_RPC),
  ]);

  const activeSubnets = dyn.subnets
    .filter((s) => s.netuid > 0 && s.taoIn > 0)
    .sort((a, b) => b.taoIn - a.taoIn);

  const featuredAudits = {};
  for (const netuid of FEATURED_NETUIDS) {
    const info = dyn.subnets.find((s) => s.netuid === netuid);
    if (!info) continue;
    const neuronRes = await fetchSubnetNeurons(netuid, FINNEY_MAINNET_RPC);
    const report = auditSubnet(info, neuronRes.neurons);
    featuredAudits[String(netuid)] = report;
    console.log(
      `  [SN${netuid} ${report.subnetName}] Grade=${report.grade} (${report.healthScore}/100) | Nakamoto=${report.decentralization.nakamoto51} | CopyPairs=${report.weightCopying.flaggedPairsCount} | YumaCorr=${report.yumaParity.liveIncentiveCorrelation.toFixed(3)}`,
    );
  }

  const snapshot = {
    schemaVersion: '1.0.0',
    capturedAtIso: new Date().toISOString(),
    rpcUrl: FINNEY_MAINNET_RPC,
    chainStatus: status,
    networkTotals: {
      activeSubnets: activeSubnets.length,
      totalPoolTao: Number(activeSubnets.reduce((s, x) => s + x.taoIn, 0).toFixed(2)),
      totalMovingPriceSum: Number(activeSubnets.reduce((s, x) => s + Math.max(0, x.movingPrice), 0).toFixed(6)),
    },
    topSubnets: activeSubnets.slice(0, 32).map((s) => ({
      netuid: s.netuid,
      name: s.name,
      symbol: s.symbol,
      tempo: s.tempo,
      taoIn: Number(s.taoIn.toFixed(2)),
      alphaIn: Number(s.alphaIn.toFixed(2)),
      alphaOut: Number(s.alphaOut.toFixed(2)),
      spotPriceTao: Number(s.spotPriceTao.toFixed(6)),
      movingPrice: Number(s.movingPrice.toFixed(6)),
      taoInEmissionPerBlock: Number(s.taoInEmissionPerBlock.toFixed(6)),
      subnetVolumeTao: Number(s.subnetVolumeTao.toFixed(2)),
      ownerHotkey: s.ownerHotkey,
      githubRepo: s.githubRepo,
    })),
    featuredAudits,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  console.log(`Saved live Finney snapshot (${activeSubnets.length} subnets, block #${status.blockNumber}) -> ${OUT_PATH}`);
}

main().catch((err) => {
  console.error('[snapshot failed]', err);
  process.exit(1);
});
