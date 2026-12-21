/**
 * Live Bittensor Subnet Health, Decentralization & Weight-Copying Collusion Auditor.
 * Computes Nakamoto Coefficient, Gini inequality, dTAO AMM slippage, and pairwise
 * validator cosine-similarity clusters directly from live Finney `NeuronInfo` & `DynamicInfo`.
 */
import { replayLiveSubnetYuma, simulateDtaoShock } from './yuma.mjs';

export function computeGini(values) {
  const arr = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const n = arr.length;
  if (n === 0) return 0;
  const total = arr.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let weightedSum = 0;
  for (let i = 0; i < n; i++) {
    weightedSum += (2 * (i + 1) - n - 1) * arr[i];
  }
  return weightedSum / (n * total);
}

/** Minimum number of validators needed to exceed threshold (default 51% = Yuma kappa takeover) */
export function computeNakamoto(stakes, threshold = 0.51) {
  const sorted = stakes.filter((s) => s > 0).sort((a, b) => b - a);
  const total = sorted.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let cum = 0;
  for (let i = 0; i < sorted.length; i++) {
    cum += sorted[i];
    if (cum / total >= threshold) return i + 1;
  }
  return sorted.length;
}

function sparseCosineSimilarity(wA, wB) {
  if (!wA.length || !wB.length) return 0;
  const mapA = new Map();
  let normA = 0;
  for (const [uid, val] of wA) {
    if (val > 0) {
      mapA.set(uid, val);
      normA += val * val;
    }
  }
  let dot = 0;
  let normB = 0;
  for (const [uid, val] of wB) {
    if (val > 0) {
      normB += val * val;
      const aVal = mapA.get(uid);
      if (aVal !== undefined) dot += aVal * val;
    }
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Detect pairwise validator weight-copying clusters on live subnet neurons.
 * Excludes protocol-level dominant miner-burn UIDs (>=50% normalized weight across >=50% of active validators)
 * so honest dTAO burn subnets (e.g., SN8/SN64) are not falsely flagged, and normalizes flagged stake
 * against ALL permitted subnet validators' stake.
 */
export function detectWeightCopying(neurons, opts = {}) {
  const threshold = opts.cosineThreshold ?? 0.985;
  const minNonZeroWeights = opts.minNonZeroWeights ?? 5;

  const allPermitted = neurons.filter((n) => n.validatorPermit);
  const totalSubnetValidatorStake = allPermitted.reduce((a, v) => a + (v.totalStake || 0), 0);

  // Identify protocol-level dominant burn UID (if >=50% of weight-setting validators allocate >=50% weight to 1 UID)
  const weightSetters = allPermitted.filter((n) => Array.isArray(n.weights) && n.weights.length > 0);
  const burnVotes = new Map();
  for (const v of weightSetters) {
    let rowSum = 0;
    let topUid = -1;
    let topVal = 0;
    for (const [uid, val] of v.weights) {
      if (val > 0) {
        rowSum += val;
        if (val > topVal) {
          topVal = val;
          topUid = uid;
        }
      }
    }
    if (rowSum > 0 && topVal / rowSum >= 0.5 && topUid >= 0) {
      burnVotes.set(topUid, (burnVotes.get(topUid) || 0) + 1);
    }
  }
  const excludedBurnUids = new Set();
  if (weightSetters.length >= 4) {
    for (const [uid, cnt] of burnVotes.entries()) {
      if (cnt / weightSetters.length >= 0.5) excludedBurnUids.add(uid);
    }
  }

  const validators = allPermitted
    .map((n) => ({
      ...n,
      effectiveWeights: (n.weights || []).filter(([uid, w]) => w > 0 && !excludedBurnUids.has(uid)),
    }))
    .filter((n) => n.effectiveWeights.length >= minNonZeroWeights);

  const pairs = [];
  const adj = new Map();
  for (const v of validators) adj.set(v.uid, new Set());

  for (let i = 0; i < validators.length; i++) {
    for (let j = i + 1; j < validators.length; j++) {
      const a = validators[i];
      const b = validators[j];
      const cos = sparseCosineSimilarity(a.effectiveWeights, b.effectiveWeights);
      if (cos >= threshold) {
        const blockLag = Math.abs((a.lastUpdate || 0) - (b.lastUpdate || 0));
        const leaderUid = (a.lastUpdate || 0) <= (b.lastUpdate || 0) ? a.uid : b.uid;
        pairs.push({
          uidA: a.uid,
          uidB: b.uid,
          hotkeyA: a.hotkey,
          hotkeyB: b.hotkey,
          stakeA: a.totalStake,
          stakeB: b.totalStake,
          cosine: cos,
          blockLag,
          likelyLeaderUid: leaderUid,
          sharedTargets: a.effectiveWeights.filter(([t]) => b.effectiveWeights.some(([t2]) => t2 === t)).length,
        });
        adj.get(a.uid).add(b.uid);
        adj.get(b.uid).add(a.uid);
      }
    }
  }

  pairs.sort((a, b) => b.cosine - a.cosine || (b.stakeA + b.stakeB) - (a.stakeA + a.stakeB));

  // Connected component clustering
  const visited = new Set();
  const clusters = [];
  const byUid = new Map(validators.map((v) => [v.uid, v]));

  for (const v of validators) {
    if (visited.has(v.uid) || adj.get(v.uid).size === 0) continue;
    const queue = [v.uid];
    const members = [];
    visited.add(v.uid);
    while (queue.length) {
      const cur = queue.shift();
      members.push(cur);
      for (const nxt of adj.get(cur)) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    const clusterStake = members.reduce((s, uid) => s + (byUid.get(uid)?.totalStake || 0), 0);
    clusters.push({
      memberUids: members.sort((a, b) => a - b),
      size: members.length,
      combinedStake: clusterStake,
      stakeSharePct: totalSubnetValidatorStake > 0 ? (clusterStake / totalSubnetValidatorStake) * 100 : 0,
    });
  }
  clusters.sort((a, b) => b.stakeSharePct - a.stakeSharePct);

  const flaggedUids = new Set(clusters.flatMap((c) => c.memberUids));
  const flaggedStake = [...flaggedUids].reduce((s, uid) => s + (byUid.get(uid)?.totalStake || 0), 0);

  return {
    threshold,
    minNonZeroWeights,
    excludedBurnUids: [...excludedBurnUids],
    totalPermittedValidators: allPermitted.length,
    evaluatedValidators: validators.length,
    flaggedPairsCount: pairs.length,
    flaggedValidatorsCount: flaggedUids.size,
    flaggedStakeSharePct: totalSubnetValidatorStake > 0 ? (flaggedStake / totalSubnetValidatorStake) * 100 : 0,
    clusters,
    topPairs: pairs.slice(0, 15),
  };
}

/**
 * Full deterministic subnet health & consensus audit.
 */
export function auditSubnet(dynamicInfo, neurons, opts = {}) {
  const activeNeurons = neurons.filter((n) => n.active);
  const validators = neurons.filter((n) => n.validatorPermit);
  const settingWeights = validators.filter((n) => n.weights.length > 0);
  const miners = neurons.filter((n) => !n.validatorPermit);

  const valStakes = validators.map((v) => v.totalStake);
  const totalValidatorStake = valStakes.reduce((a, b) => a + b, 0);
  const nakamoto51 = computeNakamoto(valStakes, 0.51);
  const stakeGini = computeGini(valStakes);
  const incentiveGini = computeGini(miners.map((m) => m.incentive));
  const dividendGini = computeGini(validators.map((v) => v.dividends));

  const copying = detectWeightCopying(neurons, opts);
  const replayV2 = replayLiveSubnetYuma(neurons, { yuma3On: false, liquidAlphaOn: true });
  const replayV3 = replayLiveSubnetYuma(neurons, { yuma3On: true, liquidAlphaOn: true });
  const bestIsV3 = replayV3.liveDividendCorrelation > replayV2.liveDividendCorrelation;
  const yumaReplay = bestIsV3 ? replayV3 : replayV2;
  const detectedYumaMode = bestIsV3 ? 'Yuma v3' : 'Yuma v2';

  // dTAO liquidity depth check: 10% Alpha unstake price impact
  let dtaoRisk = null;
  if (dynamicInfo && dynamicInfo.taoIn > 0 && dynamicInfo.alphaIn > 0) {
    dtaoRisk = simulateDtaoShock({
      taoIn: dynamicInfo.taoIn,
      alphaIn: dynamicInfo.alphaIn,
      alphaOut: dynamicInfo.alphaOut,
      action: 'unstake_alpha',
      shockPct: 10,
    });
  }

  // Deterministic 0–100 health score & findings
  let score = 100;
  const findings = [];

  if (nakamoto51 <= 2) {
    score -= 28;
    findings.push({
      severity: 'HIGH',
      code: 'LOW_NAKAMOTO',
      message: `Nakamoto coefficient (51% kappa takeover) is only ${nakamoto51} validator(s) — vulnerable to consensus capture.`,
    });
  } else if (nakamoto51 <= 4) {
    score -= 12;
    findings.push({
      severity: 'MEDIUM',
      code: 'MODERATE_NAKAMOTO',
      message: `Nakamoto coefficient is ${nakamoto51}; diversifying validator stake improves kappa resilience.`,
    });
  }

  if (copying.flaggedStakeSharePct >= 30) {
    score -= 24;
    findings.push({
      severity: 'HIGH',
      code: 'WEIGHT_COPYING_CLUSTER',
      message: `${copying.flaggedValidatorsCount} validators (${copying.flaggedStakeSharePct.toFixed(1)}% stake) exhibit cosine >= ${copying.threshold} weight similarity; enable Commit-Reveal v3 & Liquid Alpha.`,
    });
  } else if (copying.flaggedPairsCount > 0) {
    score -= 10;
    findings.push({
      severity: 'MEDIUM',
      code: 'WEIGHT_SIMILARITY_WATCH',
      message: `${copying.flaggedPairsCount} validator pair(s) share cosine >= ${copying.threshold} weights (${copying.flaggedStakeSharePct.toFixed(1)}% stake).`,
    });
  }

  if (incentiveGini >= 0.78) {
    score -= 12;
    findings.push({
      severity: 'MEDIUM',
      code: 'HIGH_INCENTIVE_CONCENTRATION',
      message: `Miner incentive Gini is ${incentiveGini.toFixed(3)} — verify top miners aren't exploiting scoring loopholes.`,
    });
  }

  if (validators.length > 0 && settingWeights.length / validators.length < 0.5) {
    score -= 14;
    findings.push({
      severity: 'MEDIUM',
      code: 'INACTIVE_VALIDATOR_WEIGHTS',
      message: `Only ${settingWeights.length}/${validators.length} permitted validators currently have non-empty on-chain weights (may reflect active Commit-Reveal hiding or inactive validators).`,
    });
  }

  if (dtaoRisk && Math.abs(dtaoRisk.priceImpactPct) >= 20) {
    score -= 12;
    findings.push({
      severity: 'MEDIUM',
      code: 'THIN_DTAO_LIQUIDITY',
      message: `10% Alpha unstake causes ${dtaoRisk.priceImpactPct.toFixed(1)}% spot price shock (${dynamicInfo.taoIn.toFixed(1)} TAO pool reserve).`,
    });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade = score >= 88 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 45 ? 'D' : 'F';

  return {
    netuid: dynamicInfo?.netuid ?? neurons[0]?.netuid ?? 0,
    subnetName: dynamicInfo?.name || `Subnet ${neurons[0]?.netuid ?? 0}`,
    symbol: dynamicInfo?.symbol || '',
    healthScore: score,
    grade,
    counts: {
      totalUids: neurons.length,
      activeUids: activeNeurons.length,
      validators: validators.length,
      validatorsWithWeights: settingWeights.length,
      miners: miners.length,
    },
    decentralization: {
      totalValidatorStake,
      nakamoto51,
      stakeGini,
      incentiveGini,
      dividendGini,
    },
    weightCopying: copying,
    yumaParity: {
      detectedMode: detectedYumaMode,
      liveIncentiveCorrelation: yumaReplay.liveIncentiveCorrelation,
      liveDividendCorrelation: yumaReplay.liveDividendCorrelation,
      incentiveMae: yumaReplay.incentiveMae,
    },
    dtaoPool: dynamicInfo
      ? {
          taoIn: dynamicInfo.taoIn,
          alphaIn: dynamicInfo.alphaIn,
          alphaOut: dynamicInfo.alphaOut,
          spotPriceTao: dynamicInfo.spotPriceTao,
          movingPrice: dynamicInfo.movingPrice,
          taoEmissionPerBlock: dynamicInfo.taoInEmissionPerBlock,
          tenPctUnstakeImpactPct: dtaoRisk?.priceImpactPct ?? 0,
        }
      : null,
    findings,
  };
}
