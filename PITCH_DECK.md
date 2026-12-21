# YumaForge — Pitch & Go-To-Market Summary

**Track:** 2026 Bittensor Global Hackathon — Track 2: Developer Tools & Infrastructure  
**Live App:** https://lhortl.github.io/bittensor-yumaforge/  
**Repo:** https://github.com/LHorTL/bittensor-yumaforge  

---

## 1. The Problem
Bittensor now runs **141+ active dTAO subnets** securing hundreds of thousands of staked TAO. Yet subnet teams still ship incentive mechanisms blind:
- **Weight-copying clusters** quietly extract validator dividends across dozens of subnets (our live Finney audit immediately flagged 66 high-similarity pairs on SN8 and 78 pairs on SN64 at `cosine >= 0.985`).
- **Hyperparameter misconfiguration** (`kappa`, `alpha_low`, `alpha_high`, `bonds_penalty`, Commit-Reveal period) causes catastrophic cartel capture or bond lock-in only discovered *after* real TAO is at risk.
- **Heavy inspection stack**: Existing tools require Python `btcli` environments or closed-source third-party indexers.

## 2. The Solution — YumaForge
A **zero-dependency, browser-native + CLI + MCP Bittensor Subtensor v600 consensus auditing and adversarial stress-testing suite**:
1. **Direct Browser-to-Finney SCALE Engine**: Decodes raw `SubnetInfoRuntimeApi_get_all_dynamic_info` and `NeuronInfoRuntimeApi_get_neurons` bytes straight from `https://entrypoint-finney.opentensor.ai` with **0 trailing bytes** and **0 backend servers**.
2. **Exact Yuma v2/v3 + Liquid Alpha Math**: Auto-fits live subnet Yuma mode and achieves **`r = 1.000`** live Pearson correlation on both incentives and dividends on `SN1 Apex` (plus `0.995–0.996` dividend parity on `SN4 Targon` & `SN8 Vanta`), while excluding protocol miner-burn UIDs from weight-copying false positives.
3. **6 Adversarial Stress-Test Scenarios**: Weight-copying free-rider, self-voting cartel `κ` boundary sweep, 16-UID Sybil miner flood, Liquid Alpha bond-capture sweep, constant-product dTAO whale unstake shock, and Commit-Reveal lag sensitivity.
4. **Drop-In CI Gate & 6-Tool MCP Server**: Subnet repos add `yumaforge audit --netuid <N> --min-score 60` to GitHub Actions and expose live consensus diagnostics to Claude/Cursor/AI Ops agents.

## 3. Target Users & Go-To-Market (GTM)
- **Primary Users**:
  1. **Subnet Founders & Mechanism Designers** — run `yumaforge stress-test` locally before mainnet burn/launch and wire `yumaforge audit` into weekly CI monitoring.
  2. **Validators & Stakers / Delegation Desks** — inspect real-time Nakamoto risk, dTAO AMM slippage, and weight-copying clusters before allocating TAO.
  3. **Autonomous AI Agents** — plug `mcp/yumaforge-mcp.mjs` into trading, delegation, and DevOps agents.
- **Distribution & Open-Source Growth**:
  - Zero-install static web workbench on GitHub Pages + zero-dependency `npx yumaforge` CLI + MIT-licensed SCALE/Yuma library ready for adoption by existing Bittensor wallets, explorers, and subnet templates.
  - Phase 2 roadmap: add historical multi-block Commit-Reveal drift tracking, automated GitHub Action marketplace release (`yumaforge-action`), and Bittensor EVM precompile staking simulation.
