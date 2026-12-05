import { describe, expect, it } from 'vitest';
import { buildBuildingEnvelope } from './buildingEnvelope';

describe('buildBuildingEnvelope', () => {
  it('is deterministic and produces unique part IDs across cutaway, translucent, and closed modes', () => {
    for (const roofMode of ['cutaway', 'translucent', 'closed'] as const) {
      const a = buildBuildingEnvelope(130, 100, { entryX: -22.5, roofMode });
      const b = buildBuildingEnvelope(130, 100, { entryX: -22.5, roofMode });
      expect(a).toEqual(b);
      expect(new Set(a.map((p) => p.id)).size).toBe(a.length);
      for (const part of a) {
        part.size.forEach((n) => expect(n).toBeGreaterThan(0));
      }
    }
  });

  it('builds complete perimeter walls, slatted entrance portal, loading docks, and east parking lot in cutaway mode without roof slab', () => {
    const parts = buildBuildingEnvelope(130, 100, { entryX: -22.5, roofMode: 'cutaway' });
    expect(parts.some((p) => p.id === 'env-wall-west-body')).toBe(true);
    expect(parts.some((p) => p.id === 'env-wall-east-body')).toBe(true);
    expect(parts.some((p) => p.id === 'env-portal-slat-0')).toBe(true);
    expect(parts.some((p) => p.id === 'env-portal-canopy-deck')).toBe(true);
    expect(parts.some((p) => p.id === 'env-east-lot-asphalt')).toBe(true);
    expect(parts.some((p) => p.id === 'env-lot-car-0-body')).toBe(true);
    expect(parts.some((p) => p.id === 'env-dock-truck-0-box')).toBe(true);
    expect(parts.some((p) => p.id === 'env-front-bus-roof')).toBe(true);
    expect(parts.some((p) => p.id === 'env-roof-main-slab')).toBe(false);
  });

  it('adds full commercial roof assembly (skylights, penthouse, HVAC chillers, safety walkway) in closed and translucent modes', () => {
    const closed = buildBuildingEnvelope(130, 100, { entryX: -22.5, roofMode: 'closed' });
    const translucent = buildBuildingEnvelope(130, 100, { entryX: -22.5, roofMode: 'translucent' });

    const closedSlab = closed.find((p) => p.id === 'env-roof-main-slab');
    const glassSlab = translucent.find((p) => p.id === 'env-roof-main-slab');
    expect(closedSlab).toBeDefined();
    expect(closedSlab?.transparent).toBe(false);
    expect(glassSlab?.transparent).toBe(true);

    for (const id of [
      'env-skylight-west-glass',
      'env-skylight-east-glass',
      'env-hatch-0-0-glass',
      'env-penthouse-body',
      'env-hvac-north-body',
      'env-hvac-west-body',
      'env-hvac-se-body',
      'env-roof-walk-n',
    ]) {
      expect(closed.some((p) => p.id === id)).toBe(true);
    }
  });

  it('rejects invalid dimensions', () => {
    expect(() => buildBuildingEnvelope(10, 100)).toThrow();
  });
});
