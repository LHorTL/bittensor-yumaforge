#!/usr/bin/env node
/**
 * YumaForge Model Context Protocol (MCP) Server — Bittensor Subtensor v600 Consensus Intelligence
 *
 * Exposes 6 deterministic tools for AI agents to inspect live Bittensor Finney Mainnet/Testnet
 * subnets, detect validator weight-copying clusters, replay Yuma v2/v3 consensus, and simulate
 * dTAO AMM liquidity shocks with zero external dependencies.
 *
 * Usage:
 *   node mcp/yumaforge-mcp.mjs              # stdio JSON-RPC 2.0 MCP server
 *   node mcp/yumaforge-mcp.mjs --self-test  # offline protocol + engine self-test
 */
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FINNEY_MAINNET_RPC,
  FINNEY_TESTNET_RPC,
  fetchAllDynamicSubnets,
  fetchChainStatus,
  fetchSubnetNeurons,
} from '../src/rpc.mjs';
import { auditSubnet, detectWeightCopying } from '../src/audit.mjs';
import { runStressTestSuite, simulateDtaoShock } from '../src/yuma.mjs';

const TOOLS = [
  {
    name: 'yumaforge_finney_status',
    description: 'Query live Bittensor Finney Mainnet or Testnet block height, runtime version, active subnet count, and total TAO pool liquidity.',
    inputSchema: {
      type: 'object',
      properties: {
        network: { type: 'string', enum: ['mainnet', 'testnet'] },
        rpcUrl: { type: 'string' },
      },
    },
  },
  {
    name: 'yumaforge_list_subnets',
    description: 'List top live Bittensor dTAO subnets sorted by TAO pool reserve or emission rate.',
    inputSchema: {
      type: 'object',
      properties: {
        network: { type: 'string', enum: ['mainnet', 'testnet'] },
        limit: { type: 'integer', minimum: 1, maximum: 64 },
        sortBy: { type: 'string', enum: ['taoIn', 'spotPriceTao', 'taoInEmissionPerBlock'] },
      },
    },
  },
  {
    name: 'yumaforge_audit_subnet',
    description: 'Run full live consensus health audit on a Bittensor subnet (Nakamoto coefficient, Gini, weight-copying clusters, Yuma v3 replay correlation, and dTAO liquidity shock).',
    inputSchema: {
      type: 'object',
      required: ['netuid'],
      properties: {
        netuid: { type: 'integer', minimum: 1 },
        network: { type: 'string', enum: ['mainnet', 'testnet'] },
        cosineThreshold: { type: 'number', minimum: 0.5, maximum: 1.0 },
      },
    },
  },
  {
    name: 'yumaforge_detect_weight_copying',
    description: 'Detect pairwise validator weight-copying clusters on a live Bittensor subnet or custom neuron payload.',
    inputSchema: {
      type: 'object',
      properties: {
        netuid: { type: 'integer', minimum: 1 },
        network: { type: 'string', enum: ['mainnet', 'testnet'] },
        cosineThreshold: { type: 'number', minimum: 0.5, maximum: 1.0 },
        neurons: { type: 'array', description: 'Optional offline neuron array for unit/CI testing' },
      },
    },
  },
  {
    name: 'yumaforge_simulate_dtao_shock',
    description: 'Simulate a constant-product dTAO AMM whale unstake or stake injection shock and calculate exact price impact, slippage, and emission-share shift.',
    inputSchema: {
      type: 'object',
      required: ['taoIn', 'alphaIn'],
      properties: {
        taoIn: { type: 'number', exclusiveMinimum: 0 },
        alphaIn: { type: 'number', exclusiveMinimum: 0 },
        alphaOut: { type: 'number', minimum: 0 },
        action: { type: 'string', enum: ['unstake_alpha', 'stake_tao'] },
        shockPct: { type: 'number', exclusiveMinimum: 0, maximum: 95 },
      },
    },
  },
  {
    name: 'yumaforge_stress_test_suite',
    description: 'Run all 6 adversarial Bittensor Yuma v2/v3 + Liquid Alpha + dTAO subnet stress tests with custom hyperparameters.',
    inputSchema: {
      type: 'object',
      properties: {
        kappa: { type: 'number', minimum: 0.1, maximum: 0.9 },
        alphaLow: { type: 'number', minimum: 0.05, maximum: 0.95 },
        alphaHigh: { type: 'number', minimum: 0.05, maximum: 0.99 },
        cartelStakePct: { type: 'number', minimum: 5, maximum: 90 },
        shockPct: { type: 'number', minimum: 1, maximum: 80 },
      },
    },
  },
];

function getRpcUrl(args = {}) {
  if (args.rpcUrl) return args.rpcUrl;
  if (process.env.BITTENSOR_RPC_URL) return process.env.BITTENSOR_RPC_URL;
  return args.network === 'testnet' ? FINNEY_TESTNET_RPC : FINNEY_MAINNET_RPC;
}

export async function handleToolCall(name, args = {}) {
  const rpcUrl = getRpcUrl(args);

  switch (name) {
    case 'yumaforge_finney_status': {
      const [status, dyn] = await Promise.all([
        fetchChainStatus(rpcUrl),
        fetchAllDynamicSubnets(rpcUrl),
      ]);
      return {
        ...status,
        activeSubnets: dyn.subnets.length,
        totalPoolTao: Number(dyn.subnets.reduce((s, x) => s + x.taoIn, 0).toFixed(2)),
      };
    }
    case 'yumaforge_list_subnets': {
      const dyn = await fetchAllDynamicSubnets(rpcUrl);
      const sortBy = args.sortBy || 'taoIn';
      const limit = Math.min(Math.max(Number(args.limit || 12), 1), 64);
      const sorted = dyn.subnets
        .filter((s) => s.netuid > 0)
        .sort((a, b) => (b[sortBy] || 0) - (a[sortBy] || 0))
        .slice(0, limit)
        .map((s) => ({
          netuid: s.netuid,
          name: s.name,
          symbol: s.symbol,
          taoIn: Number(s.taoIn.toFixed(2)),
          alphaIn: Number(s.alphaIn.toFixed(2)),
          spotPriceTao: Number(s.spotPriceTao.toFixed(5)),
          taoInEmissionPerBlock: Number(s.taoInEmissionPerBlock.toFixed(5)),
          tempo: s.tempo,
        }));
      return { rpcUrl, count: sorted.length, subnets: sorted };
    }
    case 'yumaforge_audit_subnet': {
      const netuid = Number(args.netuid);
      if (!Number.isInteger(netuid) || netuid < 1 || netuid > 65535) {
        throw new Error(`Invalid netuid: expected integer in [1, 65535], got ${args.netuid}`);
      }
      const threshold = args.cosineThreshold !== undefined ? Number(args.cosineThreshold) : 0.985;
      if (!Number.isFinite(threshold) || threshold < 0.5 || threshold > 1.0) {
        throw new Error(`Invalid cosineThreshold: expected [0.5, 1.0], got ${args.cosineThreshold}`);
      }
      const [status, dyn, neuronRes] = await Promise.all([
        fetchChainStatus(rpcUrl),
        fetchAllDynamicSubnets(rpcUrl),
        fetchSubnetNeurons(netuid, rpcUrl),
      ]);
      const info = dyn.subnets.find((s) => s.netuid === netuid) || null;
      return {
        blockNumber: status.blockNumber,
        audit: auditSubnet(info, neuronRes.neurons, {
          cosineThreshold: threshold,
        }),
      };
    }
    case 'yumaforge_detect_weight_copying': {
      const threshold = args.cosineThreshold !== undefined ? Number(args.cosineThreshold) : 0.985;
      if (!Number.isFinite(threshold) || threshold < 0.5 || threshold > 1.0) {
        throw new Error(`Invalid cosineThreshold: expected [0.5, 1.0], got ${args.cosineThreshold}`);
      }
      let neurons;
      if (Array.isArray(args.neurons)) {
        neurons = args.neurons;
      } else {
        const netuid = Number(args.netuid ?? 1);
        if (!Number.isInteger(netuid) || netuid < 1 || netuid > 65535) {
          throw new Error(`Invalid netuid: expected integer in [1, 65535], got ${args.netuid}`);
        }
        neurons = (await fetchSubnetNeurons(netuid, rpcUrl)).neurons;
      }
      return detectWeightCopying(neurons, { cosineThreshold: threshold });
    }
    case 'yumaforge_simulate_dtao_shock': {
      return simulateDtaoShock({
        taoIn: Number(args.taoIn),
        alphaIn: Number(args.alphaIn),
        alphaOut: Number(args.alphaOut || 0),
        action: args.action || 'unstake_alpha',
        shockPct: Number(args.shockPct || 15),
      });
    }
    case 'yumaforge_stress_test_suite': {
      return runStressTestSuite(args);
    }
    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

async function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'yumaforge-bittensor-mcp', version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized' || isNotification) return null;
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    if (!params || typeof params.name !== 'string') {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing params.name' } };
    }
    try {
      const data = await handleToolCall(params.name, params.arguments || {});
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: String(err?.message || err) }) }],
        },
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function runSelfTest() {
  const initRes = await handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  if (initRes.result.serverInfo.name !== 'yumaforge-bittensor-mcp') throw new Error('init failed');
  const listRes = await handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  if (listRes.result.tools.length !== 6) throw new Error('expected 6 tools');

  const stress = await handleToolCall('yumaforge_stress_test_suite', { kappa: 0.5, cartelStakePct: 35 });
  if (stress.scenarios.length !== 6) throw new Error('expected 6 stress scenarios');

  const shock = await handleToolCall('yumaforge_simulate_dtao_shock', {
    taoIn: 100_000,
    alphaIn: 250_000,
    shockPct: 15,
  });
  if (!(shock.priceImpactPct < 0)) throw new Error('expected negative unstake impact');

  const copyRes = await handleToolCall('yumaforge_detect_weight_copying', {
    neurons: [
      { uid: 0, hotkey: '5ValA', validatorPermit: true, totalStake: 500, lastUpdate: 100, weights: [[2, 50000], [3, 10000], [4, 3000], [5, 1500], [6, 1035]] },
      { uid: 1, hotkey: '5ValB', validatorPermit: true, totalStake: 300, lastUpdate: 112, weights: [[2, 50000], [3, 10000], [4, 3000], [5, 1500], [6, 1035]] },
    ],
  });
  if (copyRes.flaggedPairsCount !== 1 || copyRes.clusters.length !== 1) {
    throw new Error('weight copying self-test failed');
  }

  console.log(
    JSON.stringify({
      ok: true,
      server: 'yumaforge-bittensor-mcp',
      tools: listRes.result.tools.map((t) => t.name),
      stressScenarios: stress.scenarios.length,
      dtaoShockImpactPct: Number(shock.priceImpactPct.toFixed(2)),
      flaggedCopyClusters: copyRes.clusters.length,
    }),
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--self-test')) {
    runSelfTest().catch((e) => {
      console.error(e);
      process.exit(1);
    });
  } else {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const resp = await handleJsonRpc(JSON.parse(trimmed));
        if (resp) process.stdout.write(JSON.stringify(resp) + '\n');
      } catch (err) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(err) } }) + '\n');
      }
    });
  }
}
