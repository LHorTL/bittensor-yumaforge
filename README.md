# YumaForge — Live Bittensor Finney Consensus Auditor, Yuma v2/v3 Stress Lab & dTAO Simulator

> **Live Zero-Wallet Web Workbench (Direct Finney Mainnet CORS RPC):** https://lhortl.github.io/bittensor-yumaforge/  
> **Live Demo Video (1080p HD):** https://lhortl.github.io/bittensor-yumaforge/yumaforge-demo.mp4  
> **Built for:** 2026 Bittensor Global Hackathon — **Track 2: Developer Tools & Infrastructure**

---

## Why YumaForge?

Under **Subtensor v600** (**dTAO Dynamic TAO + Yuma Consensus v2/v3 + Liquid Alpha + Commit-Reveal**), subnet owners, validators, and TAO stakers face three painful blind spots:

1. **Blind subnet launches**: Developers push scoring code onto Bittensor without locally stress-testing **weight-copying free-riders**, **validator–miner self-voting cartels**, **Sybil miner floods**, or **dTAO AMM whale unstake shocks**.
2. **Heavy tooling friction**: Inspecting live validator weight-copying clusters, Nakamoto (`51% κ`) takeover risk, or live Yuma consensus parity typically requires running Python `btcli` nodes or trusting centralized closed-source dashboards.
3. **No AI-agent consensus tooling**: Autonomous DevOps and validator agents lack a zero-dependency MCP interface to audit live Bittensor subnets before delegating stake or shipping subnet updates.

**YumaForge** solves all three with **zero npm dependencies**: a pure-JS Substrate SCALE decoder connecting **directly from the browser (or CLI / MCP)** to **live Bittensor Finney Mainnet (`https://entrypoint-finney.opentensor.ai`, `node-subtensor v600`)**, paired with an exact Yuma v2/v3 + Liquid Alpha + dTAO AMM adversarial stress-testing engine.

---

## Verified Parity on Live Bittensor Finney Mainnet (`node-subtensor v600`)

Direct zero-dependency Substrate SCALE decoding (`bytesRead === bytesTotal`, **0 trailing bytes**) + auto-fitted live Yuma v2/v3 replay correlation verified against live Bittensor Finney Mainnet (Block `#9,770,236`, **141 active dTAO subnets**):

| Live Finney Subnet | Detected Mode | Incentive Corr (`r`) | Dividend Corr (`r`) | Copy Stake % (`cos ≥ 0.985`) | Burn UID Excluded |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **SN1 — Apex** | Yuma v2 | **`1.000`** | **`1.000`** | `1.38%` (3 pairs) | `UID 248` |
| **SN4 — Targon** | Yuma v2 | **`1.000`** | **`0.995`** | `0.00%` (0 pairs) | `UID 156` |
| **SN8 — Vanta** | Yuma v2 | **`1.000`** | **`0.996`** | `98.24%` (66 pairs) | `UID 117` |
| **SN19 — blockmachine** | Yuma v2 | **`0.993`** | **`0.948`** | `91.80%` (28 pairs) | None |
| **SN64 — Chutes** | Yuma v2 | **`1.000`** | **`0.978`** | `98.58%` (78 pairs) | None |

---

## Architecture

```mermaid
flowchart LR
  Finney["Live Bittensor Finney RPC (v600 · CORS *)"] -->|"state_call: get_all_dynamic_info / get_neurons"| Scale["Pure-JS Substrate SCALE + SS58 Blake2b Decoder"]
  Scale --> Audit["Consensus Auditor (Nakamoto 51%, Gini, Cosine Weight-Copying Clusters)"]
  Scale --> Yuma["Exact Subtensor Yuma v2/v3 + Liquid Alpha + dTAO AMM Engine"]
  Audit --> Web["Zero-Wallet Live Web Workbench (GitHub Pages)"]
  Yuma --> Web
  Audit --> CLI["CI/CD Gate CLI (yumaforge audit --min-score)"]
  Yuma --> MCP["6-Tool Stdio MCP Server (Claude / Cursor / Agents)"]
```

### Exact Subtensor v600 Math Implemented (`src/yuma.mjs`)
- **Stake-weighted median consensus & clipping**: `weighted_median_col(active_stake, weights, kappa)` + column clipping + `validator_trust = row_sum(clipped_weights)`.
- **Both Yuma v2 & Yuma v3 (`Yuma3On`)**: Supports `bonds_penalty` interpolation (`W * (1 - p) + clippedW * p`), Yuma v2 stake-weighted bond deltas, and Yuma v3 direct EMA bonds with stake-weighted dividends.
- **Exact Liquid Alpha (`alpha_sigmoid`)**: Implements `diff_buy = clamp(W - C, 0, 1)`, `diff_sell = clamp(B - W, 0, 1)`, steepness-scaled logistic sigmoid clamped to `[alpha_low, alpha_high]`.
- **dTAO Constant-Product AMM**: Preserves exact invariant `TAO_in × Alpha_in = k` (`< 1e-12` relative error) under whale Alpha unstake & TAO stake shocks, modeling spot price impact, execution slippage, and moving-price EMA emission share shift.

---

## How to Run (Zero Dependencies — Node.js 20+)

```bash
# Run all 5 automated test suites (Yuma math, live Finney SCALE 0-byte-drift, Audit/CLI, 6-tool MCP, Web E2E)
npm run web:build && npm run test:all

# Serve the static web workbench locally (optional)
npx serve web/dist
```

### Developer CLI & CI/CD Consensus Gate
```bash
# Live Bittensor Finney Mainnet status & total dTAO pool liquidity
node cli/yumaforge.mjs status

# Audit any live Finney or Testnet subnet (exits with code 2 if score < --min-score)
node cli/yumaforge.mjs audit --netuid 1 --threshold 0.985 --min-score 40
node cli/yumaforge.mjs audit --netuid 8 --network mainnet --json

# Run all 6 adversarial consensus & dTAO stress tests
node cli/yumaforge.mjs stress-test --kappa 0.5 --alpha-low 0.1 --alpha-high 0.9 --cartel-pct 35 --shock-pct 15

# Simulate a 20% Alpha whale unstake shock on live Subnet 64 reserves
node cli/yumaforge.mjs dtao-shock --netuid 64 --shock-pct 20
```

### Connect the 6-Tool MCP Server (`mcp/yumaforge-mcp.mjs`)
```json
{
  "mcpServers": {
    "bittensor-yumaforge": {
      "command": "node",
      "args": ["./mcp/yumaforge-mcp.mjs"],
      "env": {
        "BITTENSOR_RPC_URL": "https://entrypoint-finney.opentensor.ai"
      }
    }
  }
}
```
Exposed tools: `yumaforge_finney_status`, `yumaforge_list_subnets`, `yumaforge_audit_subnet`, `yumaforge_detect_weight_copying`, `yumaforge_simulate_dtao_shock`, `yumaforge_stress_test_suite`.

---

## Repository Layout

```text
bittensor-yumaforge/
├── src/
│   ├── scale.mjs                   # Zero-dep Substrate SCALE decoder + pure-JS Blake2b SS58 encoder
│   ├── rpc.mjs                     # Direct CORS JSON-RPC client (Finney Mainnet & Testnet)
│   ├── yuma.mjs                    # Exact Subtensor v600 Yuma v2/v3, Liquid Alpha & dTAO AMM engine
│   └── audit.mjs                   # Nakamoto, Gini, pairwise cosine weight-copying & health grading
├── cli/yumaforge.mjs               # Developer CLI & CI/CD consensus gate
├── mcp/yumaforge-mcp.mjs           # 6-tool stdio JSON-RPC 2.0 MCP server
├── scripts/
│   ├── fetch_finney_snapshot.mjs   # Captures verified live Finney baseline snapshot
│   ├── build_web.mjs               # Static GitHub Pages bundler with SHA-256 cache-busting
│   └── verify_web_e2e.mjs          # Live RPC, UI compliance, a11y & occlusion verification
├── tests/                          # Unit & live Finney integration test suites
├── web/                            # Pure-white Swiss-editorial Live Finney Workbench
└── PITCH_DECK.md                   # Written GTM & architecture pitch summary
```

---

## License

MIT — see [LICENSE](./LICENSE).
