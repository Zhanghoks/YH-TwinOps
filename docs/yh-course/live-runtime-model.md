# YH-TwinOps v3.2 Live Operations Runtime — Architecture Decision Record (ADR)

- **Date**: 2026-11-25
- **Baseline Verified**: `main @ e3313264c186015cac87ab32b6094719b38bd143`
- **Unmerged Dependency Audit**: PR #4 (`feat/yh-product-placement-domain @ 59d70165eb050f05dba877e843542d915d376bbc`) is OPEN on remote `Zhanghoks/YH-TwinOps` and intentionally **not merged** without maintainer approval.
- **Boundary Policy**: All operating, customer, transaction, stock, and incident data are strictly `synthetic: true` teaching simulation data. No real Yonghui POS/ERP integration, no real personal identifiers.

## 1. Dependency Gate & PR #4 Coexistence
- `main @ e331326` contains the 16 seeded SKUs (`YH-DEMO-001`..`YH-DEMO-016`) and 5 pilot fixtures (`F029`, `F050`, `F074`, `F077`, `F107`) in `apps/web/src/catalog/`.
- Rather than duplicating PR #4's `packages/merchandising`, v3.2 defines strict runtime stock contracts (`StockKey`, `StockState`, `RuntimeStockReading`, `SkuStockObservationCompat`) in `@yh/contracts` (`operating-runtime.ts`) using the exact same `YH-DEMO-*` IDs and 5 pilot fixture IDs for `FIXTURE` scope, while using explicit `ZONE_POOL` scope for non-pilot retail zones. When PR #4 merges, its `projectSkuInventory` adapter plugs directly into `RuntimeView.stockReadings` with zero schema collision.
- Legacy `operatingModel.ts` (`DEMO-P01`..`DEMO-F01`), `operatingClock.ts` (随钟模拟), and `18:00 异常教学` remain intact and selectable via a mode toggle for full backward compatibility and rollback.

## 2. Core Invariants
1. **Single Logical Clock**: All business timestamps use integer `simMinute` (UTC ISO persisted, `Asia/Shanghai` displayed). `advanceRuntime(state, nMinutes)` is 100% pure and deterministic (no `Date.now()`, `Math.random()`, or unsorted map iteration).
2. **Keyed Domain PRNG**: `hashKey(seed, dayIndex, domain, entityKey, occurrenceIndex)` isolates `arrivals`, `baskets`, `service`, `incidents`, and `deliveries`. Forking a what-if branch or invoking extra service rolls in a candidate cannot shift exogenous arrivals or incident schedules.
3. **Conservation Laws (Checked Every Tick)**:
   - Shoppers: `dayEntrants - dayExited === activeShoppers.length` (within current day plus carry-over active shoppers), and sum of zone occupancies equals active in-store shoppers.
   - Checkout: `Q_end = Q_start + arrivals - serviceStarts - abandonments`; `B_end = B_start + serviceStarts - completions - interruptions`. Open lanes `<= layoutLaneCapacity` and `<= availableQualifiedStaff`.
   - POS: Every `SaleCompleted` is integer cents; `totalCents === sum(line.qty * line.unitPriceCents)`. Store daily revenue equals sum of zone-attributed sales (checkout records throughput, never double-counts sales).
   - Inventory: For every `StockKey`, `opening + received - sold === shelfAvailable + backroomAvailable + reservedInBasket + returnsPending + replenishmentInTransit`, all components `>= 0`, and `shelfAvailable <= displayCapacity` when `displayCapacity !== null`.
4. **Truth vs Observation Separation**: `SENSOR_OFFLINE` halts signal emission for the targeted scope while internal simulation continues. Observed KPIs degrade to `UNKNOWN` (`value: null`) — never `0` — until `FeedRestored` emits fresh observations.
5. **Atomic Persistence & Recovery**: `RuntimeRepository` writes committed tick batches to `apps/api/data/runtime/<runId>/events.jsonl` and atomic temp-rename checkpoints to `checkpoint.json` every 15 sim-minutes and on day/action boundaries. Incomplete JSONL tail lines are quarantined on startup recovery; replay reconstructs identical `canonicalStateHash`.
6. **Human Approval & Idempotent Execution**: Approval status (`PENDING/APPROVED/REJECTED`) is strictly separate from execution status (`NOT_SCHEDULED/SCHEDULED/RUNNING/COMPLETED/FAILED/EXPIRED/CANCELLED`). Approved actions re-validate resources within a 5-sim-minute validity window and enter the runtime command queue with an idempotent `commandId`.

## 3. Rollback Strategy
- The top bar preserves a direct toggle back to Legacy `随钟模拟 / 18:00 异常教学` without altering legacy state or localStorage keys.
- Runtime logs and checkpoints live in isolated `apps/api/data/runtime/` directories with `schemaVersion: 1`.
