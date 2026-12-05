import { describe, expect, it } from 'vitest';
import { Group, PerspectiveCamera } from 'three';
import { computeDepthZIndex, isGroupBehindCamera, projectToScreen } from './SceneHtml';

describe('SceneHtml projection helpers', () => {
  it('projects a 3D point in front of the camera to viewport center', () => {
    const camera = new PerspectiveCamera(50, 16 / 9, 0.5, 1000);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const group = new Group();
    group.position.set(0, 0, 0);
    group.updateMatrixWorld();

    const [x, y] = projectToScreen(group, camera, { width: 1000, height: 600 });
    expect(Math.round(x)).toBe(500);
    expect(Math.round(y)).toBe(300);
    expect(isGroupBehindCamera(group, camera)).toBe(false);
    expect(computeDepthZIndex(group, camera, [10, 0])).toBe(10);
  });

  it('detects objects positioned behind the camera', () => {
    const camera = new PerspectiveCamera(50, 1, 0.5, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const group = new Group();
    group.position.set(0, 0, 20);
    group.updateMatrixWorld();

    expect(isGroupBehindCamera(group, camera)).toBe(true);
  });
});
