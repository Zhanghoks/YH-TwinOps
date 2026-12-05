import { memo, useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { trafficPose } from './trafficModel';

const CAR_COUNT = 16;
const CAR_COLORS = [
  '#e6eaec',
  '#8d9aa0',
  '#2f3b44',
  '#425c70',
  '#b5a898',
  '#546862',
  '#d4dce0',
  '#636e76',
].map((hex) => new THREE.Color(hex));

export const CityTraffic = memo(function CityTraffic({
  width,
  depth,
  center,
  paused,
  onMetrics,
}: {
  width: number;
  depth: number;
  center: readonly [number, number];
  paused: boolean;
  onMetrics?: (value: string) => void;
}) {
  const bodies = useRef<THREE.InstancedMesh>(null);
  const cabins = useRef<THREE.InstancedMesh>(null);
  const roofs = useRef<THREE.InstancedMesh>(null);
  const wheels = useRef<THREE.InstancedMesh>(null);
  const rims = useRef<THREE.InstancedMesh>(null);
  const headlights = useRef<THREE.InstancedMesh>(null);
  const taillights = useRef<THREE.InstancedMesh>(null);
  const shadows = useRef<THREE.InstancedMesh>(null);

  const time = useRef(0);
  const stats = useRef({ frames: 0, start: 0 });
  const invalidate = useThree((s) => s.invalidate);
  const object = useMemo(() => new THREE.Object3D(), []);

  const bodyGeo = useMemo(() => new RoundedBoxGeometry(1.66, 0.62, 4.05, 3, 0.16), []);
  const cabinGeo = useMemo(() => new RoundedBoxGeometry(1.42, 0.56, 2.05, 3, 0.16), []);
  const roofGeo = useMemo(() => new RoundedBoxGeometry(1.32, 0.12, 1.56, 2, 0.05), []);
  useEffect(
    () => () => {
      bodyGeo.dispose();
      cabinGeo.dispose();
      roofGeo.dispose();
    },
    [bodyGeo, cabinGeo, roofGeo],
  );

  const updateCars = (t: number, initColors = false) => {
    for (let i = 0; i < CAR_COUNT; i++) {
      const p = trafficPose(width, depth, t, i % 8, i < 8 ? 0 : 1);
      const c = Math.cos(p.yaw);
      const s = Math.sin(p.yaw);

      // 主车身（倒角流线体）
      object.position.set(p.x, 0.62, p.z);
      object.rotation.set(0, p.yaw, 0);
      object.scale.set(1, 1, 1);
      object.updateMatrix();
      bodies.current?.setMatrixAt(i, object.matrix);

      // 深色反光玻璃座舱
      object.position.set(p.x - s * 0.18, 1.12, p.z - c * 0.18);
      object.updateMatrix();
      cabins.current?.setMatrixAt(i, object.matrix);

      // 同色烤漆车顶盖
      object.position.set(p.x - s * 0.20, 1.38, p.z - c * 0.20);
      object.updateMatrix();
      roofs.current?.setMatrixAt(i, object.matrix);

      // 车底柔和接触阴影
      object.position.set(p.x, 0.02, p.z);
      object.rotation.set(-Math.PI / 2, 0, -p.yaw);
      object.updateMatrix();
      shadows.current?.setMatrixAt(i, object.matrix);

      // 前照灯（暖白）与后尾灯（宝石红）
      for (let side = 0; side < 2; side++) {
        const lx = side === 0 ? -0.56 : 0.56;
        object.rotation.set(0, p.yaw, 0);
        object.position.set(p.x + lx * c + 1.98 * s, 0.64, p.z - lx * s + 1.98 * c);
        object.updateMatrix();
        headlights.current?.setMatrixAt(i * 2 + side, object.matrix);

        object.position.set(p.x + lx * c - 1.98 * s, 0.68, p.z - lx * s - 1.98 * c);
        object.updateMatrix();
        taillights.current?.setMatrixAt(i * 2 + side, object.matrix);
      }

      // 4 组 16 边平滑轮胎 + 银色铝合金轮毂
      for (let j = 0; j < 4; j++) {
        const x = j < 2 ? -0.80 : 0.80;
        const z = j % 2 === 0 ? -1.24 : 1.24;
        const wx = p.x + x * c + z * s;
        const wz = p.z - x * s + z * c;
        object.position.set(wx, 0.30, wz);
        object.rotation.set(0, p.yaw, Math.PI / 2);
        object.updateMatrix();
        wheels.current?.setMatrixAt(i * 4 + j, object.matrix);

        const rimOff = j < 2 ? -0.84 : 0.84;
        object.position.set(p.x + rimOff * c + z * s, 0.30, p.z - rimOff * s + z * c);
        object.updateMatrix();
        rims.current?.setMatrixAt(i * 4 + j, object.matrix);
      }

      if (initColors) {
        const paint = CAR_COLORS[i % CAR_COLORS.length]!;
        bodies.current?.setColorAt(i, paint);
        roofs.current?.setColorAt(i, paint);
      }
    }

    for (const mesh of [
      bodies.current,
      cabins.current,
      roofs.current,
      wheels.current,
      rims.current,
      headlights.current,
      taillights.current,
      shadows.current,
    ]) {
      if (mesh) mesh.instanceMatrix.needsUpdate = true;
    }
    if (initColors) {
      if (bodies.current?.instanceColor) bodies.current.instanceColor.needsUpdate = true;
      if (roofs.current?.instanceColor) roofs.current.instanceColor.needsUpdate = true;
    }
  };

  useEffect(() => {
    updateCars(0, true);
    stats.current = { frames: 0, start: performance.now() };
    invalidate();
  }, [width, depth, invalidate]);

  useEffect(() => {
    if (!paused) stats.current = { frames: 0, start: performance.now() };
  }, [paused]);

  useFrame((state, delta) => {
    if (paused || document.hidden) return;
    time.current += Math.min(delta, 0.05);
    updateCars(time.current, false);
    if (!onMetrics) return;
    const now = performance.now();
    stats.current.frames++;
    if (now - stats.current.start >= 2000) {
      const fps = (stats.current.frames * 1000) / (now - stats.current.start);
      onMetrics(
        `${fps.toFixed(1)} 帧/秒 · ${state.gl.info.render.calls} 绘制 · ${(state.gl.info.render.triangles / 1000).toFixed(0)}k 三角面`,
      );
      stats.current = { frames: 0, start: now };
    }
  });

  return (
    <group position={[center[0], 0, center[1]]}>
      <instancedMesh ref={bodies} args={[bodyGeo, undefined, CAR_COUNT]} frustumCulled={false} castShadow receiveShadow>
        <meshPhysicalMaterial
          roughness={0.22}
          metalness={0.44}
          clearcoat={1}
          clearcoatRoughness={0.1}
          envMapIntensity={1.35}
        />
      </instancedMesh>
      <instancedMesh ref={roofs} args={[roofGeo, undefined, CAR_COUNT]} frustumCulled={false} castShadow>
        <meshPhysicalMaterial
          roughness={0.22}
          metalness={0.44}
          clearcoat={1}
          clearcoatRoughness={0.1}
          envMapIntensity={1.35}
        />
      </instancedMesh>
      <instancedMesh ref={cabins} args={[cabinGeo, undefined, CAR_COUNT]} frustumCulled={false}>
        <meshPhysicalMaterial
          color="#263946"
          roughness={0.08}
          metalness={0.18}
          clearcoat={1}
          clearcoatRoughness={0.06}
          envMapIntensity={1.65}
        />
      </instancedMesh>
      <instancedMesh ref={wheels} args={[undefined, undefined, CAR_COUNT * 4]} frustumCulled={false}>
        <cylinderGeometry args={[0.30, 0.30, 0.20, 16]} />
        <meshStandardMaterial color="#24292c" roughness={0.86} metalness={0.05} />
      </instancedMesh>
      <instancedMesh ref={rims} args={[undefined, undefined, CAR_COUNT * 4]} frustumCulled={false}>
        <cylinderGeometry args={[0.17, 0.17, 0.14, 14]} />
        <meshStandardMaterial color="#cfd8dc" roughness={0.24} metalness={0.82} envMapIntensity={1.3} />
      </instancedMesh>
      <instancedMesh ref={headlights} args={[undefined, undefined, CAR_COUNT * 2]} frustumCulled={false}>
        <boxGeometry args={[0.28, 0.14, 0.10]} />
        <meshStandardMaterial color="#fff8e0" emissive="#ffeec2" emissiveIntensity={1.1} roughness={0.2} />
      </instancedMesh>
      <instancedMesh ref={taillights} args={[undefined, undefined, CAR_COUNT * 2]} frustumCulled={false}>
        <boxGeometry args={[0.30, 0.13, 0.10]} />
        <meshStandardMaterial color="#d93838" emissive="#c42b2b" emissiveIntensity={0.85} roughness={0.2} />
      </instancedMesh>
      <instancedMesh ref={shadows} args={[undefined, undefined, CAR_COUNT]} frustumCulled={false}>
        <planeGeometry args={[2.0, 4.35]} />
        <meshBasicMaterial color="#182024" transparent opacity={0.32} depthWrite={false} />
      </instancedMesh>
    </group>
  );
});
