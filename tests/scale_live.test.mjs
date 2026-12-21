import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FINNEY_MAINNET_RPC,
  fetchAllDynamicSubnets,
  fetchChainStatus,
  fetchSubnetNeurons,
} from '../src/rpc.mjs';

test('live Bittensor Finney Mainnet SCALE decode of get_all_dynamic_info (0 trailing bytes)', async () => {
  const status = await fetchChainStatus(FINNEY_MAINNET_RPC);
  assert.equal(status.specName, 'node-subtensor');
  assert.ok(status.blockNumber > 9_000_000, `Unexpected block ${status.blockNumber}`);

  const dyn = await fetchAllDynamicSubnets(FINNEY_MAINNET_RPC);
  assert.equal(
    dyn.bytesRead,
    dyn.bytesTotal,
    `SCALE decode mismatch: read ${dyn.bytesRead} / ${dyn.bytesTotal}`,
  );
  assert.ok(dyn.subnets.length >= 60, `Expected >=60 subnets, got ${dyn.subnets.length}`);

  const sn1 = dyn.subnets.find((s) => s.netuid === 1);
  assert.ok(sn1, 'Subnet 1 must exist');
  assert.ok(sn1.ownerHotkey.startsWith('5'), `Expected SS58 prefix 5, got ${sn1.ownerHotkey}`);
  assert.ok(sn1.taoIn > 0 && sn1.alphaIn > 0, 'SN1 must have live dTAO pool reserves');
});

test('live Bittensor Finney Mainnet SCALE decode of get_neurons(SN1) with weights & bonds (0 trailing bytes)', async () => {
  const res = await fetchSubnetNeurons(1, FINNEY_MAINNET_RPC);
  assert.equal(
    res.bytesRead,
    res.bytesTotal,
    `NeuronInfo SCALE decode mismatch: read ${res.bytesRead} / ${res.bytesTotal}`,
  );
  assert.ok(res.neurons.length >= 32, `Expected >=32 neurons in SN1, got ${res.neurons.length}`);
  const validatorsWithWeights = res.neurons.filter((n) => n.validatorPermit && n.weights.length > 0);
  assert.ok(validatorsWithWeights.length >= 5, 'SN1 must have live validators setting weights');
  assert.ok(validatorsWithWeights[0].hotkey.startsWith('5'), 'Valid SS58 hotkey');
});
