import { buildLiveOperatingScenario } from './operatingClock';
import { buildOperatingScenario } from './operatingModel';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';

vi.mock('./useOperatingClock', () => ({ useOperatingClock: () => new Date('2026-11-13T10:30:00.000Z') }));
vi.mock('./scene/Scene', () => ({ Scene: (props: { mode: string; cameraView: string; cameraRevision: number; showLabels: boolean }) => <output data-testid="scene-state">{JSON.stringify(props)}</output> }));
vi.mock('./ui/AgentShell', () => ({ AgentShell: () => <div>Agent workspace</div> }));
vi.mock('./api', () => ({ createApprovalsClient: vi.fn(async () => null), fetchAgentStatus: vi.fn(async () => null) }));

async function openDisplayPopover(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByTestId('display-settings-trigger');
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    await user.click(trigger);
  }
}

async function openScenePopover(user: ReturnType<typeof userEvent.setup>, expandAdvanced = false) {
  const trigger = screen.getByTestId('scene-settings-trigger');
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    await user.click(trigger);
  }
  if (expandAdvanced) {
    const advanced = screen.getByTestId('advanced-inspection-toggle');
    if (!advanced.closest('details')?.open) {
      await user.click(advanced);
    }
  }
}

async function chooseCameraView(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByTestId('camera-view-select'));
  await user.click(screen.getByRole('option', { name: new RegExp(label) }));
}

describe('scene presentation controls', () => {
  it('keeps scene settings collapsed by default and closes on Escape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ assets: [] }) })));
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    render(<App />);
    const user = userEvent.setup();
    const trigger = screen.getByTestId('scene-settings-trigger');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '暂停车流' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });
    vi.unstubAllGlobals();
  });

  it('keeps fixed-size fill in the original full-store scene without changing the saved trial switch or business snapshot', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ assets: [] }) })));
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const user = userEvent.setup();
    render(<App />);
    const state = () => JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}');

    await openDisplayPopover(user);
    await user.click(screen.getByRole('radio', { name: '空货架' }));
    await user.keyboard('{Escape}');

    const start = state();
    const apply = (scope: 'cell' | 'fixture' = 'cell') => {
      fireEvent.click(screen.getByRole('radio', { name: '商品目录' }));
      fireEvent.change(screen.getByRole('searchbox', { name: '搜索商品' }), { target: { value: '饼干' } });
      fireEvent.change(screen.getByRole('combobox', { name: '铺满范围' }), { target: { value: scope } });
      fireEvent.click(screen.getByRole('button', { name: '应用到 F077 并查看' }));
    };
    apply('fixture');
    const request = state().fillRequest;
    expect(request).toMatchObject({ sku: 'YH-DEMO-004', scope: 'fixture' });
    expect(state().pilotTrials).toEqual(['F077']);
    expect(state().cameraView).toBe('F077');
    expect(state().mode).toBe('detail');
    expect(state().stocked).toBe(false);
    expect(state().snapshot).toEqual(start.snapshot);
    expect(state().layout).toEqual(start.layout);

    for (const [label, view] of [['全店视角', 'overview'], ['俯视布局', 'top']] as const) {
      const revision = state().cameraRevision;
      await chooseCameraView(user, label);
      expect(state()).toMatchObject({
        active: true,
        cameraView: view,
        mode: 'detail',
        cameraRevision: revision + 1,
        fillRequest: request,
        pilotTrials: ['F077'],
      });
      expect(state().layout).toEqual(start.layout);
      expect(state().snapshot).toEqual(start.snapshot);
      expect(state().componentId).toBeUndefined();
    }

    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '撤回 F077 填充（还原此前试换开关）' }));
    expect(state().fillRequest).toBeUndefined();
    expect(state().pilotTrials).toEqual([]);
    await user.click(screen.getByRole('button', { name: '试换 F077 食品' }));
    apply();
    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '撤回 F077 填充（还原此前试换开关）' }));
    expect(state().pilotTrials).toEqual(['F077']);
    expect(state().snapshot).toEqual(start.snapshot);
    vi.unstubAllGlobals();
  });

  it('keeps model mode separate from signals, supports reversible camera/label/advanced controls', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ assets: [{ assetId: 'baseline', status: 'approved', file: 'baseline.glb', role: 'store-shell' }] }),
      })),
    );
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const user = userEvent.setup();
    render(<App />);
    const state = () => JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}') as {
      mode: string;
      cameraView: string;
      cameraRevision: number;
      showLabels: boolean;
      showPerfStats: boolean;
    };
    expect(state().mode).toBe('detail');
    expect(state().showPerfStats).toBe(false);
    const entry = JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}');
    expect([entry.layout.widthM, entry.layout.depthM]).toEqual([130, 100]);
    expect(entry.referenceRegions.length).toBeGreaterThan(0);
    expect(entry.weather).toBe('sunny');
    expect(entry.stocked).toBe(true);
    expect(entry.f032Trial).toBe(false);

    // F032 trial via Advanced Inspection inside SceneSettingsPopover
    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '试换 F032 新架' }));
    let trial = JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}');
    expect(trial.f032Trial).toBe(true);
    expect(trial.mode).toBe('detail');
    expect(trial.cameraView).toBe('f032');
    expect(trial.layout).toEqual(entry.layout);
    expect(trial.snapshot).toEqual(entry.snapshot);
    await user.keyboard('{Escape}');

    // Stocked toggle via DisplaySettingsPopover
    await openDisplayPopover(user);
    await user.click(screen.getByRole('radio', { name: '空货架' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').f032Trial).toBe(true);
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').stocked).toBe(false);
    await user.click(screen.getByRole('radio', { name: '填充商品' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').stocked).toBe(true);
    await user.keyboard('{Escape}');

    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '回退 F032 原版' }));
    trial = JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}');
    expect(trial.f032Trial).toBe(false);
    expect(trial.cameraView).toBe('f032');
    expect(trial.layout).toEqual(entry.layout);
    await user.keyboard('{Escape}');

    // Peer workspace tabs keep Canvas mounted (active toggles false/true without unmounting)
    const sceneElement = screen.getByTestId('scene-state');
    expect(screen.queryByRole('region', { name: '门店运营驾驶舱' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: '经营看板' }));
    expect(screen.getByRole('region', { name: '门店运营驾驶舱' })).toBeTruthy();
    expect(JSON.parse(sceneElement.textContent ?? '{}').active).toBe(false);
    await user.click(screen.getByRole('radio', { name: '3D 孪生' }));
    expect(screen.getByTestId('scene-state')).toBe(sceneElement);
    expect(JSON.parse(sceneElement.textContent ?? '{}').active).toBe(true);

    expect(entry.cloudQuality).toBe('low');
    expect(entry.snapshot.atTime).toBe(buildLiveOperatingScenario(new Date('2026-11-13T10:30:00.000Z')).at);
    expect(Object.values(entry.operatingOccupancy).reduce((a, b) => Number(a) + Number(b), 0)).toBe(
      buildLiveOperatingScenario(new Date('2026-11-13T10:30:00.000Z')).current.occupancy,
    );

    await user.click(screen.getByRole('radio', { name: '经营看板' }));
    await user.click(screen.getByRole('radio', { name: '周末' }));
    let feed = JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}');
    expect(feed.snapshot.atTime).toBe(buildOperatingScenario('weekend', 18).at);
    await user.selectOptions(screen.getByRole('combobox', { name: '经营模拟时段' }), '10');
    await user.click(screen.getByRole('radio', { name: '3D 孪生' }));
    expect(screen.queryByRole('combobox', { name: '经营模拟时段' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: '经营看板' }));
    expect((screen.getByRole('combobox', { name: '经营模拟时段' }) as HTMLSelectElement).value).toBe('10');
    await user.click(screen.getByRole('radio', { name: '3D 孪生' }));

    const beforeCatalog = state();
    await user.click(screen.getByRole('radio', { name: '商品目录' }));
    expect(screen.getByRole('heading', { name: '商品目录' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: '门店运营驾驶舱' })).toBeNull();
    expect(screen.getByText(/596 个试换陈列位置/u)).toBeTruthy();
    expect(JSON.parse(sceneElement.textContent ?? '{}').active).toBe(false);
    await user.click(screen.getByRole('radio', { name: '3D 孪生' }));
    expect(screen.getByTestId('scene-state')).toBe(sceneElement);
    expect(state()).toEqual(beforeCatalog);

    feed = JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}');
    expect(feed.snapshot.atTime).toBe(buildOperatingScenario('weekend', 10).at);
    await user.click(screen.getByRole('radio', { name: '经营看板' }));
    await user.click(screen.getByRole('button', { name: '进入异常教学情景' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').operatingOccupancy).toBeUndefined();
    await user.click(screen.getByRole('button', { name: '返回经营模拟' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').snapshot.atTime).toBe(
      buildOperatingScenario('weekend', 10).at,
    );
    await user.click(screen.getByRole('radio', { name: '3D 孪生' }));

    // Customer toggle & labels via DisplaySettingsPopover
    await openDisplayPopover(user);
    await waitFor(() => expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').customersPaused).toBe(true));
    await user.click(screen.getByRole('button', { name: '隐藏顾客' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').showCustomers).toBe(false);
    await user.click(screen.getByRole('button', { name: '显示顾客' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').showCustomers).toBe(true);
    await user.click(screen.getByRole('button', { name: '隐藏分区' }));
    expect(state().showLabels).toBe(false);
    await user.click(screen.getByRole('button', { name: '显示分区' }));
    expect(state().showLabels).toBe(true);
    await user.keyboard('{Escape}');

    // Layout check -> baseline -> shell mode becomes available
    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '布局检查' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '原型基线' }));
    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '布局检查' }));
    await user.keyboard('{Escape}');

    await openDisplayPopover(user);
    await waitFor(() => expect(screen.getByRole('radio', { name: '原始外壳' }).hasAttribute('disabled')).toBe(false));
    await user.click(screen.getByRole('radio', { name: '白膜' }));
    expect(state().mode).toBe('white');
    await user.click(screen.getByRole('radio', { name: '原始外壳' }));
    expect(state().mode).toBe('shell');
    await user.click(screen.getByRole('radio', { name: '精细模型' }));
    expect(state().mode).toBe('detail');
    await user.keyboard('{Escape}');

    // Camera dropdown views + re-select increments cameraRevision
    await chooseCameraView(user, '俯视布局');
    expect(state().cameraView).toBe('top');
    const revBeforeOverview = state().cameraRevision;
    await chooseCameraView(user, '全店视角');
    await chooseCameraView(user, '全店视角');
    expect(state().cameraView).toBe('overview');
    expect(state().cameraRevision).toBe(revBeforeOverview + 2);
    await chooseCameraView(user, '入口视角');
    expect(state().cameraView).toBe('entrance');

    // Focus mode button
    await user.click(screen.getByTestId('focus-mode-button'));
    expect(document.querySelector('.main.model-focused')).toBeTruthy();
    await user.click(screen.getByTestId('focus-mode-button'));
    expect(document.querySelector('.main.model-focused')).toBeNull();

    // Component inspection via SceneSettingsPopover -> Advanced Inspection
    const baseline = JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').layout;
    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '组件检视' }));
    await user.keyboard('{Escape}');
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').componentId).toBe('vegetable');
    await user.click(screen.getByRole('button', { name: '19 定尺靠墙空架' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').componentId).toBe('dimensioned-wall');
    await openDisplayPopover(user);
    expect(screen.getByRole('radio', { name: '填充商品' }).hasAttribute('disabled')).toBe(true);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '返回门店' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').componentId).toBeUndefined();

    // Site & sky camera views + traffic/weather/cloud/perf stats
    await chooseCameraView(user, '场景全景');
    expect(state().cameraView).toBe('site');
    await chooseCameraView(user, '城市天际线');
    expect(state().cameraView).toBe('sky');

    await openScenePopover(user, true);
    await user.click(screen.getByRole('button', { name: '暂停车流' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').cityPaused).toBe(true);
    await user.selectOptions(screen.getByRole('combobox', { name: '体积云质量' }), 'high');
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').cloudQuality).toBe('high');
    await user.click(screen.getByRole('button', { name: '雨' }));
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').weather).toBe('rain');
    expect(screen.getByText('减少动态：静态雨效')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '暂停雨效' }));
    expect(screen.getByRole('button', { name: '恢复雨效' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: '性能统计' }));
    expect(state().showPerfStats).toBe(true);
    expect(JSON.parse(screen.getByTestId('scene-state').textContent ?? '{}').layout).toEqual(baseline);
    vi.unstubAllGlobals();
  });
});
