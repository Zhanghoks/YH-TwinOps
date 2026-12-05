import { describe, expect, it } from 'vitest';
import { advanceRuntime, createRunConfig, createRuntimeState, projectRuntimeView } from '@yh/operating-runtime';
import { layout as baselineLayout } from '../data';
import { generatePlanningLayout } from '../scene/planningLayout';
import { formatPhaseLabel, formatSimClock, runtimeViewToOperatingScenario } from './runtimeAdapter';

describe('runtimeAdapter', () => {
  it('formats simulation clock and business phases accurately', () => {
    expect(formatSimClock(480)).toBe('08:00');
    expect(formatSimClock(1095)).toBe('18:15');
    expect(formatSimClock(0)).toBe('00:00');
    expect(formatPhaseLabel('PREOPEN')).toBe('开店前');
    expect(formatPhaseLabel('OPEN')).toBe('营业中');
    expect(formatPhaseLabel('DRAINING')).toBe('闭店清场');
    expect(formatPhaseLabel('CLOSED')).toBe('已闭店');
  });

  it('projects RuntimeView into LiveOperatingScenario using real event-driven totals', () => {
    const denseLayout = generatePlanningLayout(baselineLayout).layout;
    const cfg = createRunConfig(denseLayout, {
      seed: 42,
      mode: 'NORMAL',
      startAt: '2026-11-16T00:00:00.000Z', // 08:00 CST
    });
    const init = createRuntimeState(denseLayout, cfg, 'test-adapter').state;
    const advanced = advanceRuntime(init, denseLayout, 95).state;
    const view = projectRuntimeView(advanced, denseLayout);
    const scenario = runtimeViewToOperatingScenario(view);

    expect(scenario.mode).toBe('live');
    expect(scenario.synthetic).toBe(true);
    expect(scenario.cumulative.entrants).toBe(view.dailyKpis.entrants);
    expect(scenario.cumulative.transactions).toBe(view.dailyKpis.transactions);
    expect(scenario.cumulative.revenueCents).toBe(view.dailyKpis.revenueCents);
    expect(scenario.actualSeries.length).toBeGreaterThanOrEqual(2);
    expect(scenario.inventory.length).toBeGreaterThan(0);
    expect(scenario.checkouts.length).toBe(view.checkoutStates.length);
  });
});
