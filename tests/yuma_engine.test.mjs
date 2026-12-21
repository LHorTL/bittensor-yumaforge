import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alphaSigmoid,
  runStressTestSuite,
  runYumaEpoch,
  simulateDtaoShock,
  weightedMedianCol,
} from '../src/yuma.mjs';

test('weightedMedianCol enforces exact kappa majority threshold', () => {
  const stake = [0.3, 0.3, 0.4];
  // Column 0: weights [0.9, 0.2, 0.1] -> at kappa=0.5, 0.3 (w=0.9) < 0.5, 0.3+0.3=0.6 >= 0.5 => median 0.2
  const W = [
    [0.9, 0.1, 0.0],
    [0.2, 0.8, 0.0],
    [0.1, 0.9, 0.0],
  ];
  const c = weightedMedianCol(stake, W, 0.5);
  assert.equal(c[0], 0.2);
  assert.equal(c[1], 0.8);
  assert.equal(c[2], 0.0);
});

test('alphaSigmoid respects [alphaLow, alphaHigh] bounds and responds to buy/sell divergence', () => {
  const low = alphaSigmoid(0.5, 0.5, 0.5, 0.7, 0.9, 1000);
  const high = alphaSigmoid(0.1, 0.95, 0.05, 0.7, 0.9, 1000);
  assert.ok(low >= 0.7 && low <= 0.9);
  assert.ok(high >= 0.7 && high <= 0.9);
  assert.ok(high > low, `Expected discovery alpha (${high}) > consensus alpha (${low})`);
});

test('self-voting cartel below kappa is clipped to 0 incentive; above kappa breaks consensus', () => {
  const suite = runStressTestSuite({ kappa: 0.5, cartelStakePct: 35 });
  const cartel = suite.scenarios.find((s) => s.id === 'self_voting_cartel');
  assert.equal(cartel.status, 'DEFENDED');
  assert.equal(cartel.metrics.current.junkMinerIncentive, 0);
  assert.ok(cartel.metrics.aboveKappaTakeover.junkMinerIncentive > 0);
});

test('Liquid Alpha lowers lagging weight-copier dividend ratio vs non-Liquid Alpha', () => {
  const suite = runStressTestSuite({ alphaLow: 0.1, alphaHigh: 0.9 });
  const copier = suite.scenarios.find((s) => s.id === 'weight_copying_freerider');
  assert.equal(copier.status, 'DEFENDED');
  assert.ok(
    copier.metrics.ratioWithLiquidAlpha < copier.metrics.ratioWithoutLiquidAlpha,
    'Liquid Alpha must penalize lagging copier',
  );
});

test('dTAO constant-product AMM preserves k = taoIn * alphaIn under unstake & stake shocks', () => {
  const unstake = simulateDtaoShock({ taoIn: 100_000, alphaIn: 250_000, alphaOut: 250_000, action: 'unstake_alpha', shockPct: 20 });
  const relErr = Math.abs(unstake.invariantKAfter - unstake.invariantKBefore) / unstake.invariantKBefore;
  assert.ok(relErr < 1e-12, `Invariant drift ${relErr}`);
  assert.ok(unstake.priceImpactPct < 0, 'Unstaking Alpha must push spot price down');

  const stake = simulateDtaoShock({ taoIn: 100_000, alphaIn: 250_000, action: 'stake_tao', shockPct: 20 });
  assert.ok(stake.priceImpactPct > 0, 'Staking TAO must push spot price up');
});

test('Yuma v2 and Yuma v3 both produce normalized incentives and dividends', () => {
  const input = {
    stake: [60, 40, 0, 0],
    validatorPermit: [true, true, false, false],
    weights: [
      [0, 0, 0.7, 0.3],
      [0, 0, 0.6, 0.4],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
  };
  for (const yuma3On of [false, true]) {
    const out = runYumaEpoch(input, { yuma3On, liquidAlphaOn: true });
    const sumInc = out.incentive.reduce((a, b) => a + b, 0);
    const sumDiv = out.dividends.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sumInc - 1) < 1e-9);
    assert.ok(Math.abs(sumDiv - 1) < 1e-9);
  }
});
