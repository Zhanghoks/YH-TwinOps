import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OrthographicCamera, PerspectiveCamera, Vector3, type Camera, type Group } from 'three';
import { useFrame, useThree } from '@react-three/fiber';

const _objPos = new Vector3();
const _camPos = new Vector3();
const _camDir = new Vector3();

export function projectToScreen(
  group: Group,
  camera: Camera,
  size: { width: number; height: number },
): [number, number] {
  const objectPos = _objPos.setFromMatrixPosition(group.matrixWorld);
  objectPos.project(camera);
  const widthHalf = size.width / 2;
  const heightHalf = size.height / 2;
  return [objectPos.x * widthHalf + widthHalf, -(objectPos.y * heightHalf) + heightHalf];
}

export function isGroupBehindCamera(group: Group, camera: Camera): boolean {
  const objectPos = _objPos.setFromMatrixPosition(group.matrixWorld);
  const cameraPos = _camPos.setFromMatrixPosition(camera.matrixWorld);
  const delta = objectPos.sub(cameraPos);
  const camDir = camera.getWorldDirection(_camDir);
  return delta.angleTo(camDir) > Math.PI / 2;
}

export function computeDepthZIndex(
  group: Group,
  camera: Camera,
  zIndexRange: readonly [number, number],
): number | undefined {
  if (camera instanceof PerspectiveCamera || camera instanceof OrthographicCamera) {
    const objectPos = _objPos.setFromMatrixPosition(group.matrixWorld);
    const cameraPos = _camPos.setFromMatrixPosition(camera.matrixWorld);
    const dist = objectPos.distanceTo(cameraPos);
    const slope = (zIndexRange[1] - zIndexRange[0]) / (camera.far - camera.near);
    const intercept = zIndexRange[1] - slope * camera.far;
    return Math.round(slope * dist + intercept);
  }
  return undefined;
}

export interface SceneHtmlProps {
  position: readonly [number, number, number];
  center?: boolean;
  zIndexRange?: readonly [number, number];
  wrapperClass?: string;
  style?: CSSProperties;
  eps?: number;
  children?: ReactNode;
}

/**
 * React 19-safe 3D-projected DOM overlay anchor for R3F scenes.
 * Defers subordinate root unmount out of React's commit phase to avoid
 * "Attempted to synchronously unmount a root while React was already rendering".
 */
export function SceneHtml({
  position,
  center = false,
  zIndexRange = [16777271, 0],
  wrapperClass,
  style,
  eps = 0.001,
  children,
}: SceneHtmlProps) {
  const { gl, camera, scene, size, events } = useThree();
  const groupRef = useRef<Group>(null);
  const elRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<Root | null>(null);
  const oldZoom = useRef(0);
  const oldPosition = useRef<[number, number]>([Number.NaN, Number.NaN]);
  const visibleRef = useRef(true);
  const lastCamState = useRef([
    Number.NaN,
    Number.NaN,
    Number.NaN,
    Number.NaN,
    Number.NaN,
    Number.NaN,
    Number.NaN,
    Number.NaN,
    0,
    0,
  ]);

  const target = (events.connected as HTMLElement | undefined) ?? gl.domElement.parentElement;

  const innerStyle = useMemo<CSSProperties>(
    () => ({
      position: 'absolute',
      transform: center ? 'translate3d(-50%,-50%,0)' : 'none',
      ...style,
    }),
    [center, style],
  );

  useLayoutEffect(() => {
    const group = groupRef.current;
    if (group === null || target === null) return;

    const el = document.createElement('div');
    if (wrapperClass !== undefined && wrapperClass.length > 0) {
      el.className = wrapperClass;
    }

    scene.updateMatrixWorld();
    group.updateWorldMatrix(true, false);
    const vec = projectToScreen(group, camera, size);
    const behind = isGroupBehindCamera(group, camera);
    visibleRef.current = !behind;
    oldPosition.current = vec;
    oldZoom.current = camera.zoom;
    lastCamState.current[0] = Number.NaN;

    el.style.cssText = `position:absolute;top:0;left:0;transform:translate3d(${vec[0]}px,${vec[1]}px,0);transform-origin:0 0;`;
    el.style.display = behind ? 'none' : 'block';
    const zIndex = computeDepthZIndex(group, camera, zIndexRange);
    if (zIndex !== undefined) el.style.zIndex = `${zIndex}`;

    target.appendChild(el);
    const currentRoot = createRoot(el);
    elRef.current = el;
    rootRef.current = currentRoot;

    return () => {
      if (rootRef.current === currentRoot) rootRef.current = null;
      if (elRef.current === el) elRef.current = null;
      el.remove();
      setTimeout(() => {
        currentRoot.unmount();
      }, 0);
    };
  }, [target, scene]);

  useLayoutEffect(() => {
    if (elRef.current !== null) {
      elRef.current.className = wrapperClass ?? '';
    }
  }, [wrapperClass]);

  useEffect(() => {
    rootRef.current?.render(<div style={innerStyle}>{children}</div>);
  }, [children, innerStyle]);

  useFrame(() => {
    const group = groupRef.current;
    const el = elRef.current;
    if (group === null || el === null) return;

    const cs = lastCamState.current;
    const cp = camera.position;
    const cq = camera.quaternion;
    if (
      cs[0] === cp.x &&
      cs[1] === cp.y &&
      cs[2] === cp.z &&
      cs[3] === cq.x &&
      cs[4] === cq.y &&
      cs[5] === cq.z &&
      cs[6] === cq.w &&
      cs[7] === camera.zoom &&
      cs[8] === size.width &&
      cs[9] === size.height
    ) {
      return;
    }
    cs[0] = cp.x;
    cs[1] = cp.y;
    cs[2] = cp.z;
    cs[3] = cq.x;
    cs[4] = cq.y;
    cs[5] = cq.z;
    cs[6] = cq.w;
    cs[7] = camera.zoom;
    cs[8] = size.width;
    cs[9] = size.height;

    camera.updateMatrixWorld();
    group.updateWorldMatrix(true, false);
    const vec = projectToScreen(group, camera, size);

    if (
      Math.abs(oldZoom.current - camera.zoom) > eps ||
      Math.abs(oldPosition.current[0] - vec[0]) > eps ||
      Math.abs(oldPosition.current[1] - vec[1]) > eps ||
      Number.isNaN(oldPosition.current[0])
    ) {
      const behind = isGroupBehindCamera(group, camera);
      const nextVisible = !behind;
      if (visibleRef.current !== nextVisible) {
        visibleRef.current = nextVisible;
        el.style.display = nextVisible ? 'block' : 'none';
      }
      const zIndex = computeDepthZIndex(group, camera, zIndexRange);
      if (zIndex !== undefined) el.style.zIndex = `${zIndex}`;
      el.style.transform = `translate3d(${vec[0]}px,${vec[1]}px,0)`;
      oldPosition.current = vec;
      oldZoom.current = camera.zoom;
    }
  });

  return <group ref={groupRef} position={[position[0], position[1], position[2]]} />;
}
