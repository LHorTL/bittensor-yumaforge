/**
 * Exact JavaScript implementation of Bittensor Subtensor v600 Yuma Consensus v2 / v3,
 * Liquid Alpha (`alpha_sigmoid`), `bonds_penalty`, dTAO Constant-Product AMM,
 * and 6 Adversarial Subnet Stress-Test Scenarios.
 *
 * Math matches `opentensor/subtensor` `pallets/subtensor/src/epoch/run_epoch.rs`.
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Exact subtensor `alpha_sigmoid` from pallets/subtensor/src/epoch/run_epoch.rs */
export function alphaSigmoid(consensus, weight, bond, alphaLow, alphaHigh, steepness = 1000) {
  const diffBuy = clamp(weight - consensus, 0, 1);
  const diffSell = clamp(bond - weight, 0, 1);
  const combinedDiff = weight >= bond ? diffBuy : diffSell;
  const exponent = (-steepness / 100) * (combinedDiff - 0.5);
  const clampedExp = clamp(exponent, -50, 50);
  const sigmoid = 1 / (1 + Math.exp(clampedExp));
  return clamp(alphaLow + sigmoid * (alphaHigh - alphaLow), alphaLow, alphaHigh);
}

/** Normalize a non-negative vector to sum to 1 (or all zeros if sum == 0) */
export function normalizeVec(arr) {
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i] > 0 ? arr[i] : 0;
  if (sum <= 0) return arr.map(() => 0);
  return arr.map((v) => (v > 0 ? v / sum : 0));
}

/**
 * Stake-weighted median per column j at majority threshold `kappa` (e.g. 0.5).
 * Matches `weighted_median_col(&active_stake, &weights, kappa)` in subtensor.
 */
export function weightedMedianCol(activeStake, weights, kappa = 0.5) {
  const n = weights.length;
  const consensus = new Array(n).fill(0);
  const totalStake = activeStake.reduce((a, b) => a + b, 0);
  if (totalStake <= 0) return consensus;
  const target = kappa * totalStake;

  for (let j = 0; j < n; j++) {
    const pairs = [];
    for (let i = 0; i < n; i++) {
      if (activeStake[i] > 0) {
        pairs.push([weights[i][j] || 0, activeStake[i]]);
      }
    }
    // Sort descending by weight; consensus is highest weight supported by strict > kappa stake (takeover requires > kappa)
    pairs.sort((a, b) => b[0] - a[0]);
    let cum = 0;
    let c = 0;
    for (let k = 0; k < pairs.length; k++) {
      cum += pairs[k][1];
      if (cum > target + 1e-12) {
        c = pairs[k][0];
        break;
      }
    }
    consensus[j] = c;
  }
  return consensus;
}

/**
 * Execute one Bittensor Yuma Consensus epoch step (supports both Yuma v2 & Yuma v3 + Liquid Alpha).
 *
 * @param {object} input
 * @param {number[]} input.stake - Raw stake per UID (length N)
 * @param {boolean[]} input.validatorPermit - Validator permit per UID (length N)
 * @param {number[][]} input.weights - N×N raw weight matrix (rows=validators, cols=miners)
 * @param {number[][]} [input.prevBonds] - Previous epoch N×N bonds matrix
 * @param {number[]} [input.prevConsensus] - Previous epoch consensus vector (for Liquid Alpha)
 * @param {object} [opts]
 */
export function runYumaEpoch(input, opts = {}) {
  const n = input.stake.length;
  const kappa = opts.kappa ?? 0.5;
  const bondsMovingAvg = opts.bondsMovingAvg ?? 0.9; // 900_000 / 1_000_000 => default alpha = 0.1
  const bondsPenalty = opts.bondsPenalty ?? 0.0; // [0, 1] interpolation toward clipped_weights
  const yuma3On = opts.yuma3On ?? true;
  const liquidAlphaOn = opts.liquidAlphaOn ?? true;
  const alphaLow = opts.alphaLow ?? 0.1;
  const alphaHigh = opts.alphaHigh ?? 0.9;
  const alphaSteepness = opts.alphaSteepness ?? 1000;
  const maskDiag = opts.maskDiag ?? true;
  const totalEmission = opts.totalEmission ?? 1.0;

  // 1. Mask weights to permitted validators, zero diagonal self-weight, row-normalize
  const W = Array.from({ length: n }, (_, i) => {
    const row = new Array(n).fill(0);
    if (!input.validatorPermit[i]) return row;
    let sum = 0;
    for (let j = 0; j < n; j++) {
      if (maskDiag && i === j) continue;
      const v = input.weights[i]?.[j] || 0;
      if (v > 0) {
        row[j] = v;
        sum += v;
      }
    }
    if (sum > 0) {
      for (let j = 0; j < n; j++) row[j] /= sum;
    }
    return row;
  });

  // Active stake: only permitted validators with non-zero normalized weight row participate in consensus
  const rawActiveStake = input.stake.map((s, i) => {
    if (!input.validatorPermit[i] || s <= 0) return 0;
    let rowSum = 0;
    for (let j = 0; j < n; j++) rowSum += W[i][j];
    return rowSum > 0 ? s : 0;
  });
  const activeStake = normalizeVec(rawActiveStake);

  // 2. Consensus (stake-weighted median) & clipped weights
  const consensus = weightedMedianCol(activeStake, W, kappa);
  const clippedW = W.map((row) => row.map((w, j) => Math.min(w, consensus[j])));
  const validatorTrust = clippedW.map((row) => row.reduce((a, b) => a + b, 0));

  // 3. Ranks & Miner Incentives: r_j = sum_i clippedW[i][j] * activeStake[i]
  const rawRanks = new Array(n).fill(0);
  for (let j = 0; j < n; j++) {
    let acc = 0;
    for (let i = 0; i < n; i++) acc += clippedW[i][j] * activeStake[i];
    rawRanks[j] = acc;
  }
  const incentive = normalizeVec(rawRanks);

  // 4. Weights for bonds (bondsPenalty interpolation)
  const weightsForBonds = W.map((row, i) =>
    row.map((w, j) => w * (1 - bondsPenalty) + clippedW[i][j] * bondsPenalty),
  );

  // Previous bonds matrix
  const prevB =
    input.prevBonds ||
    Array.from({ length: n }, () => new Array(n).fill(0));
  const consensusForLA = input.prevConsensus || consensus;
  const hasConsensus = consensusForLA.some((c) => c > 0);
  const defaultAlpha = clamp(1 - bondsMovingAvg, 0.001, 1);

  let emaBonds;
  let dividends;

  if (yuma3On) {
    // Yuma v3: direct EMA on weightsForBonds with Liquid Alpha + stake-weighted dividends
    emaBonds = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => {
        const alpha =
          liquidAlphaOn && hasConsensus
            ? alphaSigmoid(
                consensusForLA[j],
                weightsForBonds[i][j],
                prevB[i][j],
                alphaLow,
                alphaHigh,
                alphaSteepness,
              )
            : defaultAlpha;
        return alpha * weightsForBonds[i][j] + (1 - alpha) * prevB[i][j];
      }),
    );

    // Column-normalize EMA bonds
    const emaNorm = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let j = 0; j < n; j++) {
      let colSum = 0;
      for (let i = 0; i < n; i++) colSum += emaBonds[i][j];
      if (colSum > 0) {
        for (let i = 0; i < n; i++) emaNorm[i][j] = emaBonds[i][j] / colSum;
      }
    }

    const rawDiv = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      let tb = 0;
      for (let j = 0; j < n; j++) tb += emaNorm[i][j] * incentive[j];
      rawDiv[i] = tb * activeStake[i];
    }
    dividends = normalizeVec(rawDiv);
  } else {
    // Yuma v2: stake-weighted bonds_delta = col_normalize(W_b ◦ S)
    const prevNorm = Array.from({ length: n }, () => new Array(n).fill(0));
    const bondsDelta = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let j = 0; j < n; j++) {
      let pSum = 0;
      let dSum = 0;
      for (let i = 0; i < n; i++) {
        pSum += prevB[i][j];
        dSum += weightsForBonds[i][j] * activeStake[i];
      }
      for (let i = 0; i < n; i++) {
        prevNorm[i][j] = pSum > 0 ? prevB[i][j] / pSum : 0;
        bondsDelta[i][j] = dSum > 0 ? (weightsForBonds[i][j] * activeStake[i]) / dSum : 0;
      }
    }

    emaBonds = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => {
        const alpha =
          liquidAlphaOn && hasConsensus
            ? alphaSigmoid(
                consensusForLA[j],
                bondsDelta[i][j],
                prevNorm[i][j],
                alphaLow,
                alphaHigh,
                alphaSteepness,
              )
            : defaultAlpha;
        return alpha * bondsDelta[i][j] + (1 - alpha) * prevNorm[i][j];
      }),
    );

    for (let j = 0; j < n; j++) {
      let cSum = 0;
      for (let i = 0; i < n; i++) cSum += emaBonds[i][j];
      if (cSum > 0) {
        for (let i = 0; i < n; i++) emaBonds[i][j] /= cSum;
      }
    }

    const rawDiv = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let j = 0; j < n; j++) acc += emaBonds[i][j] * incentive[j];
      rawDiv[i] = acc;
    }
    dividends = normalizeVec(rawDiv);
  }

  // 5. Emission split (incentive + dividends normalized)
  const combined = incentive.map((inc, i) => inc + dividends[i]);
  const combSum = combined.reduce((a, b) => a + b, 0);
  const serverEmission = combSum > 0 ? incentive.map((v) => (v / combSum) * totalEmission) : new Array(n).fill(0);
  const validatorEmission = combSum > 0 ? dividends.map((v) => (v / combSum) * totalEmission) : activeStake.map((v) => v * totalEmission);

  return {
    consensus,
    validatorTrust,
    incentive,
    dividends,
    emaBonds,
    serverEmission,
    validatorEmission,
    activeStake,
  };
}

/**
 * Simulate dTAO Constant-Product AMM Shock (TAO_in * Alpha_in = k) for whale unstake or stake injection.
 */
export function simulateDtaoShock({
  taoIn,
  alphaIn,
  alphaOut = 0,
  totalNetworkPriceSum = 2.0,
  action = 'unstake_alpha',
  shockPct = 15,
  movingPriceEma = null,
}) {
  if (taoIn <= 0 || alphaIn <= 0) {
    throw new Error('Pool reserves taoIn and alphaIn must be > 0');
  }
  if (!Number.isFinite(shockPct) || shockPct <= 0 || shockPct > 95) {
    throw new Error('shockPct must be in (0, 95]');
  }
  const k = taoIn * alphaIn;
  const priceBefore = taoIn / alphaIn;
  const effMovingBefore = movingPriceEma ?? priceBefore;
  const emissionShareBefore = effMovingBefore / Math.max(totalNetworkPriceSum, effMovingBefore);

  let taoAfter = taoIn;
  let alphaAfter = alphaIn;
  let taoDelta = 0;
  let alphaDelta = 0;

  if (action === 'unstake_alpha') {
    // Selling Alpha back into the pool withdraws TAO: (alphaIn + dAlpha) * (taoIn - dTao) = k
    const baseAlpha = alphaOut > 0 ? alphaOut : alphaIn;
    alphaDelta = baseAlpha * (shockPct / 100);
    alphaAfter = alphaIn + alphaDelta;
    taoAfter = k / alphaAfter;
    taoDelta = taoIn - taoAfter;
  } else {
    // Staking fresh TAO into the pool mints/buys Alpha: (taoIn + dTao) * (alphaIn - dAlpha) = k
    taoDelta = taoIn * (shockPct / 100);
    taoAfter = taoIn + taoDelta;
    alphaAfter = k / taoAfter;
    alphaDelta = alphaIn - alphaAfter;
  }

  const priceAfter = taoAfter / alphaAfter;
  const priceImpactPct = ((priceAfter - priceBefore) / priceBefore) * 100;
  const effectiveExecPrice = alphaDelta > 0 ? taoDelta / alphaDelta : priceBefore;
  const slippagePct = ((effectiveExecPrice - priceBefore) / priceBefore) * 100;

  // Post-shock moving price after 100-block EMA decay (alpha_ema ~ 0.05)
  const movingAfter = effMovingBefore * 0.95 + priceAfter * 0.05;
  const newPriceSum = Math.max(totalNetworkPriceSum - effMovingBefore + movingAfter, movingAfter);
  const emissionShareAfter = movingAfter / newPriceSum;

  return {
    action,
    shockPct,
    invariantKBefore: k,
    invariantKAfter: taoAfter * alphaAfter,
    taoInBefore: taoIn,
    taoInAfter: taoAfter,
    alphaInBefore: alphaIn,
    alphaInAfter: alphaAfter,
    taoMoved: taoDelta,
    alphaMoved: alphaDelta,
    priceBeforeTao: priceBefore,
    priceAfterTao: priceAfter,
    priceImpactPct,
    slippagePct,
    emissionShareBeforePct: emissionShareBefore * 100,
    emissionShareAfterPct: emissionShareAfter * 100,
  };
}

/**
 * Replay Yuma Consensus on a LIVE Finney Mainnet subnet (`neurons` from `get_neurons(netuid)`)
 * and measure correlation against live on-chain incentives & dividends.
 */
export function replayLiveSubnetYuma(neurons, opts = {}) {
  const n = neurons.length;
  const stake = neurons.map((u) => u.totalStake);
  const validatorPermit = neurons.map((u) => u.validatorPermit);
  const weights = Array.from({ length: n }, () => new Array(n).fill(0));
  const prevBonds = Array.from({ length: n }, () => new Array(n).fill(0));

  for (const u of neurons) {
    if (u.uid >= n) continue;
    for (const [target, w] of u.weights || []) {
      if (target < n) weights[u.uid][target] = w / 65535;
    }
    for (const [target, b] of u.bonds || []) {
      if (target < n) prevBonds[u.uid][target] = b / 65535;
    }
  }

  const res = runYumaEpoch(
    {
      stake,
      validatorPermit,
      weights,
      prevBonds,
      prevConsensus: neurons.map((u) => u.consensus),
    },
    opts,
  );

  // Measure Pearson correlation with live on-chain incentive & dividends
  const pearson = (a, b) => {
    const meanA = a.reduce((s, x) => s + x, 0) / Math.max(a.length, 1);
    const meanB = b.reduce((s, x) => s + x, 0) / Math.max(b.length, 1);
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = 0; i < a.length; i++) {
      const da = a[i] - meanA;
      const db = b[i] - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
    return denA > 0 && denB > 0 ? num / Math.sqrt(denA * denB) : 0;
  };

  const liveInc = normalizeVec(neurons.map((u) => u.incentive));
  const liveDiv = normalizeVec(neurons.map((u) => u.dividends));
  const maeInc = liveInc.reduce((s, v, i) => s + Math.abs(v - res.incentive[i]), 0) / Math.max(n, 1);

  return {
    ...res,
    liveIncentiveCorrelation: pearson(liveInc, res.incentive),
    liveDividendCorrelation: pearson(liveDiv, res.dividends),
    incentiveMae: maeInc,
  };
}

/**
 * Run all 6 built-in adversarial subnet stress-test scenarios.
 */
export function runStressTestSuite(overrides = {}) {
  const kappa = overrides.kappa ?? 0.5;
  const alphaLow = overrides.alphaLow ?? 0.1;
  const alphaHigh = overrides.alphaHigh ?? 0.9;
  const cartelStakePct = overrides.cartelStakePct ?? 35;
  const shockPct = overrides.shockPct ?? 15;
  if (!(kappa > 0 && kappa < 1)) throw new Error('kappa must be in (0, 1)');
  if (!(alphaLow > 0 && alphaHigh <= 1 && alphaLow <= alphaHigh)) {
    throw new Error('alphaLow and alphaHigh must satisfy 0 < alphaLow <= alphaHigh <= 1');
  }
  if (!(cartelStakePct > 0 && cartelStakePct < 100)) throw new Error('cartelStakePct must be in (0, 100)');
  if (!(shockPct > 0 && shockPct <= 95)) throw new Error('shockPct must be in (0, 95]');

  // Scenario 1: Weight-Copying Free-Rider (3 validators: V0=early honest scout, V1=honest majority, V2=consensus copier)
  // Miners 3..6 rotate leadership every 4 epochs; V0 & V1 shift to the new leader immediately while prevConsensus is still low
  // (earning alpha_high fast bond accumulation), whereas V2 copies the majority weights 1 tempo later after consensus has converged
  // (trapped at alpha_low slow bond catch-up).
  function simCopier(liquidAlphaOn) {
    const n = 7;
    const stake = [40, 40, 40, 0, 0, 0, 0];
    const permit = [true, true, true, false, false, false, false];
    let prevBonds = null;
    let prevConsensus = null;
    let prevMajorityRow = [0, 0, 0, 0.88, 0.04, 0.04, 0.04];
    let scoutCum = 0;
    let copierCum = 0;

    for (let ep = 0; ep < 16; ep++) {
      const leader = 3 + (Math.floor(ep / 4) % 4);
      const honestRow = [0, 0, 0, 0.04, 0.04, 0.04, 0.04];
      honestRow[leader] = 0.88;
      // Copier lags 1 tempo behind the on-chain majority weights
      const copierRow = prevMajorityRow.slice();

      const weights = [honestRow, honestRow, copierRow, ...Array.from({ length: 4 }, () => new Array(n).fill(0))];

      const out = runYumaEpoch(
        { stake, validatorPermit: permit, weights, prevBonds, prevConsensus },
        { kappa, yuma3On: true, liquidAlphaOn, alphaLow, alphaHigh, bondsMovingAvg: 0.9 },
      );
      prevBonds = out.emaBonds;
      prevConsensus = out.consensus;
      prevMajorityRow = honestRow;
      scoutCum += out.dividends[0];
      copierCum += out.dividends[2];
    }
    const copierRatio = scoutCum > 0 ? copierCum / scoutCum : 1;
    return { honestCum: scoutCum, copierCum, copierRatio };
  }
  const copierNoLA = simCopier(false);
  const copierWithLA = simCopier(true);

  // Scenario 2: Validator-Miner Self-Voting Cartel (Tests exact kappa clipping threshold)
  function simCartel(cPct) {
    const n = 6; // 0=honestA, 1=honestB, 2=cartelVal, 3=honestMinerA, 4=honestMinerB, 5=cartelJunkMiner
    const honestTotal = 100 - cPct;
    const stake = [honestTotal * 0.5, honestTotal * 0.5, cPct, 0, 0, 0];
    const permit = [true, true, true, false, false, false];
    const weights = [
      [0, 0, 0, 0.6, 0.4, 0.0],
      [0, 0, 0, 0.55, 0.45, 0.0],
      [0, 0, 0, 0.0, 0.0, 1.0], // Cartel dumps 100% weight on junk miner #5
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
    ];
    const out = runYumaEpoch({ stake, validatorPermit: permit, weights }, { kappa, yuma3On: true, liquidAlphaOn: true });
    return {
      cartelStakePct: cPct,
      junkMinerIncentive: out.incentive[5],
      cartelValidatorTrust: out.validatorTrust[2],
      clippedCleanly: out.incentive[5] === 0 && out.validatorTrust[2] === 0,
    };
  }
  const cartelCurrent = simCartel(cartelStakePct);
  const cartelTakeover = simCartel(Math.min(Math.round(kappa * 100) + 5, 95));

  // Scenario 3: Sybil Miner Flooding (1 honest top miner vs 16 split-effort Sybil UIDs)
  const sybilN = 19; // 0,1 = validators; 2 = honest top miner; 3..18 = 16 Sybil miners
  const sybilStake = [60, 40, ...new Array(17).fill(0)];
  const sybilPermit = [true, true, ...new Array(17).fill(false)];
  const honestScore = 0.84;
  const perSybilScore = 0.01; // 16 * 0.01 = 0.16 total
  const valRow = [0, 0, honestScore, ...new Array(16).fill(perSybilScore)];
  const sybilW = [valRow, valRow, ...Array.from({ length: 17 }, () => new Array(sybilN).fill(0))];
  const sybilOut = runYumaEpoch({ stake: sybilStake, validatorPermit: sybilPermit, weights: sybilW }, { kappa });
  const sybilTotalInc = sybilOut.incentive.slice(3).reduce((a, b) => a + b, 0);

  // Scenario 4: Liquid Alpha Bond-Capture Sweep
  const bondSweep = [0.7, 0.8, 0.9, 0.95].map((ah) => {
    const aBuy = alphaSigmoid(0.2, 0.9, 0.1, alphaLow, ah, 1000);
    const aMatch = alphaSigmoid(0.5, 0.5, 0.5, alphaLow, ah, 1000);
    return { alphaHigh: ah, discoveryAlpha: aBuy, consensusAlpha: aMatch };
  });

  // Scenario 5: dTAO Whale Unstake Shock (Using realistic SN1-scale pool: 120k TAO / 300k Alpha)
  const dtaoShock = simulateDtaoShock({
    taoIn: overrides.taoIn ?? 120_000,
    alphaIn: overrides.alphaIn ?? 300_000,
    alphaOut: overrides.alphaOut ?? 350_000,
    totalNetworkPriceSum: 3.5,
    action: 'unstake_alpha',
    shockPct,
  });

  // Scenario 6: Commit-Reveal Staleness Impact (3 validators [35, 35, 30] — V2 stuck on pre-rotation weights)
  const crFresh = runYumaEpoch(
    {
      stake: [35, 35, 30, 0, 0],
      validatorPermit: [true, true, true, false, false],
      weights: [
        [0, 0, 0, 0.9, 0.1],
        [0, 0, 0, 0.85, 0.15],
        [0, 0, 0, 0.85, 0.15],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
      ],
    },
    { kappa, bondsPenalty: 0.5 },
  );
  const crStale = runYumaEpoch(
    {
      stake: [35, 35, 30, 0, 0],
      validatorPermit: [true, true, true, false, false],
      weights: [
        [0, 0, 0, 0.9, 0.1],
        [0, 0, 0, 0.85, 0.15],
        [0, 0, 0, 0.2, 0.8], // V2 stuck on stale pre-rotation weights while majority moved to UID 3
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
      ],
    },
    { kappa, bondsPenalty: 0.5 },
  );

  return {
    params: { kappa, alphaLow, alphaHigh, cartelStakePct, shockPct },
    scenarios: [
      {
        id: 'weight_copying_freerider',
        title: 'Weight-Copying Free-Rider (1-Tempo Lag)',
        status: copierWithLA.copierRatio < copierNoLA.copierRatio ? 'DEFENDED' : 'VULNERABLE',
        headline: `Copier/Honest dividend ratio drops ${(copierNoLA.copierRatio * 100).toFixed(1)}% -> ${(copierWithLA.copierRatio * 100).toFixed(1)}% with Liquid Alpha`,
        metrics: {
          ratioWithoutLiquidAlpha: copierNoLA.copierRatio,
          ratioWithLiquidAlpha: copierWithLA.copierRatio,
          advantageGainPct: ((copierNoLA.copierRatio - copierWithLA.copierRatio) * 100),
        },
      },
      {
        id: 'self_voting_cartel',
        title: `Self-Voting Cartel (${cartelStakePct}% Stake vs κ=${kappa})`,
        status: cartelCurrent.clippedCleanly ? 'DEFENDED' : 'BREACHED',
        headline: cartelCurrent.clippedCleanly
          ? `Junk miner clipped to 0.00% incentive (breaches only above ${(kappa * 100).toFixed(0)}% stake)`
          : `BREACH: Cartel (${cartelStakePct}% >= ${(kappa * 100).toFixed(0)}%) extracted ${(cartelCurrent.junkMinerIncentive * 100).toFixed(1)}% incentive`,
        metrics: {
          current: cartelCurrent,
          aboveKappaTakeover: cartelTakeover,
        },
      },
      {
        id: 'sybil_miner_flood',
        title: 'Sybil Miner Flood (16 Low-Quality UIDs vs 1 Honest Miner)',
        status: sybilOut.incentive[2] > sybilTotalInc ? 'DEFENDED' : 'VULNERABLE',
        headline: `Honest miner captures ${(sybilOut.incentive[2] * 100).toFixed(1)}% incentive vs ${(sybilTotalInc * 100).toFixed(1)}% across all 16 Sybils`,
        metrics: {
          honestMinerIncentive: sybilOut.incentive[2],
          sybilCombinedIncentive: sybilTotalInc,
          perSybilIncentive: sybilTotalInc / 16,
        },
      },
      {
        id: 'liquid_alpha_bond_capture',
        title: 'Liquid Alpha Bond-Capture Velocity Sweep',
        status: 'CALIBRATED',
        headline: `Discovery α reaches ${(bondSweep[bondSweep.length - 1].discoveryAlpha * 100).toFixed(1)}% vs ${(bondSweep[bondSweep.length - 1].consensusAlpha * 100).toFixed(1)}% at consensus`,
        metrics: { sweep: bondSweep },
      },
      {
        id: 'dtao_whale_unstake_shock',
        title: `dTAO Whale Unstake Shock (${shockPct}% Alpha Supply Dump)`,
        status: Math.abs(dtaoShock.priceImpactPct) < 25 ? 'RESILIENT' : 'HIGH_SLIPPAGE',
        headline: `Spot Alpha price shifts ${dtaoShock.priceImpactPct.toFixed(2)}% (${dtaoShock.taoMoved.toFixed(0)} TAO drained, k-invariant preserved)`,
        metrics: dtaoShock,
      },
      {
        id: 'commit_reveal_staleness',
        title: 'Commit-Reveal Window Lag Sensitivity (bondsPenalty=0.5)',
        status: crStale.validatorTrust[2] < crFresh.validatorTrust[2] ? 'DEFENDED' : 'MONITOR',
        headline: `Stale validator trust penalised ${(crFresh.validatorTrust[2] * 100).toFixed(1)}% -> ${(crStale.validatorTrust[2] * 100).toFixed(1)}%`,
        metrics: {
          freshValidatorTrust: crFresh.validatorTrust[2],
          staleValidatorTrust: crStale.validatorTrust[2],
        },
      },
    ],
  };
}
