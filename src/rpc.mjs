/**
 * Direct Substrate JSON-RPC client for Bittensor Finney Mainnet & Testnet (`node-subtensor v600`).
 * Supports direct browser CORS fetch (`Access-Control-Allow-Origin: *`) and Node.js 20+.
 */
import { decodeAllDynamicInfo, decodeNeurons, encodeU16LeHex } from './scale.mjs';

export const FINNEY_MAINNET_RPC = 'https://entrypoint-finney.opentensor.ai';
export const FINNEY_TESTNET_RPC = 'https://test.finney.opentensor.ai';

export async function subtensorRpc(rpcUrl, method, params = [], timeoutMs = 15_000) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!res.ok) {
    throw new Error(`Subtensor RPC HTTP ${res.status} (${method})`);
  }
  const json = await res.json();
  if (json.error) {
    throw new Error(`Subtensor RPC error (${method}): ${json.error.message || JSON.stringify(json.error)}`);
  }
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { result: json.result, latencyMs: Math.round(t1 - t0) };
}

export async function fetchChainStatus(rpcUrl = FINNEY_MAINNET_RPC) {
  const [chainRes, verRes, headerRes] = await Promise.all([
    subtensorRpc(rpcUrl, 'system_chain'),
    subtensorRpc(rpcUrl, 'state_getRuntimeVersion'),
    subtensorRpc(rpcUrl, 'chain_getHeader'),
  ]);
  return {
    rpcUrl,
    chain: chainRes.result,
    specName: verRes.result?.specName || 'node-subtensor',
    specVersion: verRes.result?.specVersion || 0,
    blockNumber: parseInt(headerRes.result?.number || '0x0', 16),
    latencyMs: headerRes.latencyMs,
  };
}

export async function fetchAllDynamicSubnets(rpcUrl = FINNEY_MAINNET_RPC) {
  const { result, latencyMs } = await subtensorRpc(rpcUrl, 'state_call', [
    'SubnetInfoRuntimeApi_get_all_dynamic_info',
    '0x',
  ]);
  const decoded = decodeAllDynamicInfo(result);
  return {
    subnets: decoded.items,
    bytesRead: decoded.bytesRead,
    bytesTotal: decoded.bytesTotal,
    latencyMs,
  };
}

export async function fetchSubnetNeurons(netuid, rpcUrl = FINNEY_MAINNET_RPC) {
  const { result, latencyMs } = await subtensorRpc(rpcUrl, 'state_call', [
    'NeuronInfoRuntimeApi_get_neurons',
    encodeU16LeHex(netuid),
  ]);
  const decoded = decodeNeurons(result);
  return {
    netuid: Number(netuid),
    neurons: decoded.neurons,
    bytesRead: decoded.bytesRead,
    bytesTotal: decoded.bytesTotal,
    latencyMs,
  };
}
