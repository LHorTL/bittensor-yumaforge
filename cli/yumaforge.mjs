#!/usr/bin/env node
/**
 * YumaForge Developer CLI — Live Bittensor Finney Consensus Auditor & Adversarial Stress-Test CI Gate.
 *
 * Commands:
 *   yumaforge status [--network mainnet|testnet]
 *   yumaforge audit --netuid <id> [--network mainnet|testnet] [--threshold 0.985] [--min-score 0] [--json]
 *   yumaforge stress-test [--kappa 0.5] [--alpha-low 0.1] [--alpha-high 0.9] [--cartel-pct 35] [--shock-pct 15] [--json]
 *   yumaforge dtao-shock --netuid <id> [--shock-pct 15] [--action unstake_alpha|stake_tao] [--json]
 */
import {
  FINNEY_MAINNET_RPC,
  FINNEY_TESTNET_RPC,
  fetchAllDynamicSubnets,
  fetchChainStatus,
  fetchSubnetNeurons,
} from '../src/rpc.mjs';
import { auditSubnet } from '../src/audit.mjs';
import { runStressTestSuite, simulateDtaoShock } from '../src/yuma.mjs';

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[k] = true;
      } else {
        flags[k] = next;
        i++;
      }
    }
  }
  return { cmd, flags };
}

function parseFiniteNum(raw, name, { min = -Infinity, max = Infinity, int = false } = {}) {
  const n = Number(raw);
  if (!Number.isFinite(n) || (int && !Number.isInteger(n)) || n < min || n > max) {
    throw new Error(`Invalid --${name}: expected ${int ? 'integer' : 'number'} in [${min}, ${max}], got "${raw}"`);
  }
  return n;
}

function resolveRpc(flags) {
  if (flags.rpc) return String(flags.rpc);
  if (flags.network === 'testnet') return FINNEY_TESTNET_RPC;
  return FINNEY_MAINNET_RPC;
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const rpcUrl = resolveRpc(flags);

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(`YumaForge CLI (Bittensor Subtensor v600 Consensus Auditor & Stress-Test CI Gate)

Usage:
  node cli/yumaforge.mjs status [--network mainnet|testnet]
  node cli/yumaforge.mjs audit --netuid 1 [--threshold 0.985] [--min-score 60] [--json]
  node cli/yumaforge.mjs stress-test [--kappa 0.5] [--cartel-pct 35] [--shock-pct 15] [--json]
  node cli/yumaforge.mjs dtao-shock --netuid 1 [--shock-pct 15] [--action unstake_alpha|stake_tao] [--json]`);
    return;
  }

  if (cmd === 'status') {
    const [status, dyn] = await Promise.all([
      fetchChainStatus(rpcUrl),
      fetchAllDynamicSubnets(rpcUrl),
    ]);
    const out = {
      ...status,
      activeSubnets: dyn.subnets.length,
      totalPoolTao: dyn.subnets.reduce((s, x) => s + x.taoIn, 0),
    };
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'audit') {
    const netuid = parseFiniteNum(flags.netuid ?? 1, 'netuid', { min: 1, max: 65535, int: true });
    const threshold = parseFiniteNum(flags.threshold ?? 0.985, 'threshold', { min: 0.5, max: 1.0 });
    const minScore = parseFiniteNum(flags['min-score'] ?? 0, 'min-score', { min: 0, max: 100 });
    const [status, dyn, neuronRes] = await Promise.all([
      fetchChainStatus(rpcUrl),
      fetchAllDynamicSubnets(rpcUrl),
      fetchSubnetNeurons(netuid, rpcUrl),
    ]);
    const info = dyn.subnets.find((s) => s.netuid === netuid) || null;
    const report = auditSubnet(info, neuronRes.neurons, { cosineThreshold: threshold });
    const out = { chain: status, report };

    if (flags.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(`=== YumaForge Audit: SN${report.netuid} (${report.subnetName}) @ Block #${status.blockNumber} ===`);
      console.log(`Health Grade      : ${report.grade} (${report.healthScore}/100)`);
      console.log(`UIDs / Validators : ${report.counts.totalUids} total | ${report.counts.validators} val (${report.counts.validatorsWithWeights} setting weights) | ${report.counts.miners} miners`);
      console.log(`Nakamoto (51%)    : ${report.decentralization.nakamoto51} | Stake Gini: ${report.decentralization.stakeGini.toFixed(3)} | Incentive Gini: ${report.decentralization.incentiveGini.toFixed(3)}`);
      console.log(`Weight Copying    : ${report.weightCopying.flaggedPairsCount} pairs (${report.weightCopying.flaggedStakeSharePct.toFixed(1)}% stake >= ${threshold} cosine)`);
      console.log(`Yuma Replay Corr  : Incentive r=${report.yumaParity.liveIncentiveCorrelation.toFixed(3)} | Dividends r=${report.yumaParity.liveDividendCorrelation.toFixed(3)}`);
      if (report.dtaoPool) {
        console.log(`dTAO Pool         : ${report.dtaoPool.taoIn.toFixed(1)} TAO / ${report.dtaoPool.alphaIn.toFixed(1)} Alpha | Spot=${report.dtaoPool.spotPriceTao.toFixed(4)} TAO | 10% Dump=${report.dtaoPool.tenPctUnstakeImpactPct.toFixed(2)}%`);
      }
      for (const f of report.findings) {
        console.log(`  [${f.severity}] ${f.code}: ${f.message}`);
      }
    }
    if (minScore > 0 && report.healthScore < minScore) {
      console.error(`CI GATE FAILED: healthScore ${report.healthScore} < --min-score ${minScore}`);
      process.exit(2);
    }
    return;
  }

  if (cmd === 'stress-test') {
    const suite = runStressTestSuite({
      kappa: flags.kappa !== undefined ? parseFiniteNum(flags.kappa, 'kappa', { min: 0.05, max: 0.95 }) : 0.5,
      alphaLow: flags['alpha-low'] !== undefined ? parseFiniteNum(flags['alpha-low'], 'alpha-low', { min: 0.01, max: 0.99 }) : 0.1,
      alphaHigh: flags['alpha-high'] !== undefined ? parseFiniteNum(flags['alpha-high'], 'alpha-high', { min: 0.01, max: 1.0 }) : 0.9,
      cartelStakePct: flags['cartel-pct'] !== undefined ? parseFiniteNum(flags['cartel-pct'], 'cartel-pct', { min: 1, max: 99 }) : 35,
      shockPct: flags['shock-pct'] !== undefined ? parseFiniteNum(flags['shock-pct'], 'shock-pct', { min: 1, max: 95 }) : 15,
    });
    if (flags.json) {
      console.log(JSON.stringify(suite, null, 2));
    } else {
      console.log('=== YumaForge Adversarial Yuma v2/v3 Stress-Test Suite ===');
      for (const s of suite.scenarios) {
        console.log(`  [${s.status}] ${s.title}\n    -> ${s.headline}`);
      }
    }
    return;
  }

  if (cmd === 'dtao-shock') {
    const netuid = parseFiniteNum(flags.netuid ?? 1, 'netuid', { min: 1, max: 65535, int: true });
    const shockPct = parseFiniteNum(flags['shock-pct'] ?? 15, 'shock-pct', { min: 0.1, max: 95 });
    const action = flags.action === 'stake_tao' ? 'stake_tao' : 'unstake_alpha';
    const dyn = await fetchAllDynamicSubnets(rpcUrl);
    const info = dyn.subnets.find((s) => s.netuid === netuid);
    if (!info) throw new Error(`Subnet ${netuid} not found`);
    const totalMoving = dyn.subnets.reduce((s, x) => s + Math.max(0, x.movingPrice), 0);
    const res = simulateDtaoShock({
      taoIn: info.taoIn,
      alphaIn: info.alphaIn,
      alphaOut: info.alphaOut,
      totalNetworkPriceSum: totalMoving || 2.0,
      movingPriceEma: info.movingPrice > 0 ? info.movingPrice : info.spotPriceTao,
      action,
      shockPct,
    });
    console.log(JSON.stringify({ netuid, subnetName: info.name, ...res }, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
}

main().catch((err) => {
  console.error('[yumaforge error]', err.message || err);
  process.exit(1);
});
