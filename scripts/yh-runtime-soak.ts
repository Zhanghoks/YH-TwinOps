#!/usr/bin/env tsx
/**
 * YH-TwinOps v3.2 Headless Multi-Day Soak & Conservation Harness (SPEC §17.2)
 * Usage: npx tsx scripts/yh-runtime-soak.ts --days 7 --seed 42 --mode AUTO_INCIDENTS
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  advanceRuntime,
  canonicalStateHash,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  projectRuntimeView,
  restoreFromCheckpoint,
  verifyConservation,
} from '../packages/operating-runtime/src/index';
import { parseStoreLayout, type RuntimeMode, type StoreLayout } from '../packages/contracts/src/index';
import { generatePlanningLayout } from '../apps/web/src/scene/planningLayout';

function readArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const days = Math.max(1, Number.parseInt(readArg('--days', '7'), 10) || 7);
const seed = Number.parseInt(readArg('--seed', '42'), 10) || 42;
const mode = (readArg('--mode', 'AUTO_INCIDENTS') as RuntimeMode) || 'AUTO_INCIDENTS';

const baselineLayout = parseStoreLayout(JSON.parse(readFileSync(resolve('data/store-yh-01.layout.json'), 'utf8')));
const denseLayout: StoreLayout = generatePlanningLayout(baselineLayout).layout;
const config = createRunConfig(denseLayout, {
  seed,
  mode,
  autoLoop: true,
  startAt: '2026-11-16T00:00:00.000Z',
});

let state = createRuntimeState(denseLayout, config, `soak-${days}d-s${seed}`).state;

const totalMinutes = days * 1440;
const tickDurationsMs: number[] = [];
const conservationErrors: string[] = [];
let maxActiveShoppers = 0;
let maxHeapMb = 0;

const startedAt = performance.now();
for (let m = 0; m < totalMinutes; m++) {
  const t0 = performance.now();
  state = advanceRuntime(state, denseLayout, 1, { checkConservation: false }).state;
  tickDurationsMs.push(performance.now() - t0);

  if (state.activeShoppers.length > maxActiveShoppers) {
    maxActiveShoppers = state.activeShoppers.length;
  }

  if (m % 60 === 59) {
    const report = verifyConservation(state);
    if (!report.ok) {
      conservationErrors.push(`minute ${m + 1}: ${report.violations.join('; ')}`);
    }
    const heapMb = process.memoryUsage().heapUsed / (1024 * 1024);
    if (heapMb > maxHeapMb) maxHeapMb = heapMb;
  }
}

const totalMs = performance.now() - startedAt;
const sorted = [...tickDurationsMs].sort((a, b) => a - b);
const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;

// Checkpoint round-trip integrity check
const cp = createCheckpoint(state);
const restored = restoreFromCheckpoint(cp);
const checkpointHashMatch = canonicalStateHash(state) === canonicalStateHash(restored);
const finalView = projectRuntimeView(state, denseLayout);

const summary = {
  synthetic: true,
  days,
  seed,
  mode,
  totalMinutes,
  wallTimeMs: Number(totalMs.toFixed(1)),
  tickMs: {
    p50: Number(p50.toFixed(3)),
    p95: Number(p95.toFixed(3)),
    p99: Number(p99.toFixed(3)),
  },
  maxActiveShoppers,
  peakHeapMb: Number(maxHeapMb.toFixed(1)),
  completedDays: finalView.completedDays.length,
  totalEventsGenerated: state.seq,
  incidentsCount: state.incidents.length,
  alertEpisodesCount: state.alertEpisodes.length,
  conservationViolationCount: conservationErrors.length,
  checkpointHashMatch,
  finalHash: canonicalStateHash(state),
};

console.log(JSON.stringify(summary, null, 2));

if (conservationErrors.length > 0 || !checkpointHashMatch) {
  console.error('SOAK FAILED:', conservationErrors.slice(0, 5));
  process.exit(1);
}
