/**
 * 3D 门店分区瞬时密度覆盖层（单 Canvas 复用，零外部资产）：
 * - 对每个分区绘制平滑过渡的连续热力地面着色层，实时响应动态仿真数据变化
 * - 偏忙/拥堵区域附加高对比边框围合与居中于实时人群最密处的程序化径向热力核心光晕
 * - 在 useFrame 内使用指数阻尼（THREE.MathUtils.damp）平滑过渡色相与不透明度，零帧级 GC 分配
 */
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import type { ZoneDensityEntry, ZoneDensityOverlayModel } from './zoneDensityOverlay';

const _targetFill = new THREE.Color();
const _targetBorder = new THREE.Color();

/** 生成程序化径向高斯热力贴图（用于拥堵人群热点中心柔和光晕，零外部文件依赖）。 */
function createRadialHeatTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.62)');
  grad.addColorStop(0.62, 'rgba(255, 255, 255, 0.22)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function ZoneDensityPatch({
  entry,
  selected,
  reducedMotion,
  radialTexture,
  onSelect,
}: {
  entry: ZoneDensityEntry;
  selected: boolean;
  reducedMotion: boolean;
  radialTexture: THREE.CanvasTexture | null;
  onSelect: (zoneId: string) => void;
}) {
  const [x0, z0, x1, z1] = entry.rect;
  const w = Math.max(0.5, x1 - x0);
  const d = Math.max(0.5, z1 - z0);
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;

  const floorMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const borderMatsRef = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const hotspotMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const hotspotMeshRef = useRef<THREE.Mesh>(null);

  const showHighlightBorder = selected || entry.tier === 'congested' || entry.tier === 'busy';
  const showHotspot = (entry.tier === 'congested' || entry.tier === 'busy') && radialTexture !== null;
  const borderThickness = entry.tier === 'congested' || selected ? 0.42 : 0.28;
  const targetOpacity = selected ? Math.max(entry.opacity, 0.46) : entry.opacity;

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.1);
    const floorMat = floorMatRef.current;
    if (floorMat) {
      _targetFill.set(entry.fillHex);
      if (reducedMotion) {
        floorMat.color.copy(_targetFill);
        floorMat.opacity = targetOpacity;
      } else {
        const lerpAlpha = 1 - Math.exp(-6.5 * dt);
        floorMat.color.lerp(_targetFill, lerpAlpha);
        floorMat.opacity = THREE.MathUtils.damp(floorMat.opacity, targetOpacity, 6.5, dt);
      }
    }

    if (showHighlightBorder) {
      _targetBorder.set(selected ? '#f59e0b' : entry.borderHex);
      const borderTargetOpacity = selected ? 0.96 : entry.tier === 'congested' ? 0.92 : 0.78;
      for (let i = 0; i < borderMatsRef.current.length; i += 1) {
        const mat = borderMatsRef.current[i];
        if (!mat) continue;
        if (reducedMotion) {
          mat.color.copy(_targetBorder);
          mat.opacity = borderTargetOpacity;
        } else {
          mat.color.lerp(_targetBorder, 1 - Math.exp(-7 * dt));
          mat.opacity = THREE.MathUtils.damp(mat.opacity, borderTargetOpacity, 7, dt);
        }
      }
    }

    if (showHotspot && hotspotMatRef.current && hotspotMeshRef.current) {
      const baseAlpha = entry.tier === 'congested' ? 0.48 : 0.28;
      const pulse = reducedMotion
        ? 1
        : 0.92 + 0.08 * Math.sin(state.clock.elapsedTime * (entry.tier === 'congested' ? 2.6 : 1.7));
      hotspotMatRef.current.color.set(entry.fillHex);
      hotspotMatRef.current.opacity = baseAlpha * pulse;
      const scale = reducedMotion ? 1 : 0.96 + 0.06 * pulse;
      hotspotMeshRef.current.scale.set(scale, scale, 1);
    }
  });

  const handlePointerDown = (e: ThreeEvent<MouseEvent>): void => {
    e.stopPropagation();
    onSelect(entry.zoneId);
  };

  return (
    <group name={`density-zone-${entry.zoneId}`}>
      {/* 连续色阶瞬时密度地面热力覆膜 */}
      <mesh
        position={[cx, 0.038, cz]}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={2}
        onPointerDown={handlePointerDown}
      >
        <planeGeometry args={[w, d]} />
        <meshBasicMaterial
          ref={floorMatRef}
          color={entry.fillHex}
          transparent
          opacity={targetOpacity}
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-1}
          polygonOffsetUnits={-1}
        />
      </mesh>

      {/* 偏忙 / 拥堵 / 选中分区高对比围框 */}
      {showHighlightBorder && (
        <group position={[cx, 0.052, cz]}>
          <mesh position={[0, 0, -d / 2 + borderThickness / 2]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[w, borderThickness]} />
            <meshBasicMaterial
              ref={(el) => {
                borderMatsRef.current[0] = el;
              }}
              color={selected ? '#f59e0b' : entry.borderHex}
              transparent
              opacity={0.88}
              depthWrite={false}
            />
          </mesh>
          <mesh position={[0, 0, d / 2 - borderThickness / 2]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[w, borderThickness]} />
            <meshBasicMaterial
              ref={(el) => {
                borderMatsRef.current[1] = el;
              }}
              color={selected ? '#f59e0b' : entry.borderHex}
              transparent
              opacity={0.88}
              depthWrite={false}
            />
          </mesh>
          <mesh position={[-w / 2 + borderThickness / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[borderThickness, d]} />
            <meshBasicMaterial
              ref={(el) => {
                borderMatsRef.current[2] = el;
              }}
              color={selected ? '#f59e0b' : entry.borderHex}
              transparent
              opacity={0.88}
              depthWrite={false}
            />
          </mesh>
          <mesh position={[w / 2 - borderThickness / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[borderThickness, d]} />
            <meshBasicMaterial
              ref={(el) => {
                borderMatsRef.current[3] = el;
              }}
              color={selected ? '#f59e0b' : entry.borderHex}
              transparent
              opacity={0.88}
              depthWrite={false}
            />
          </mesh>
        </group>
      )}

      {/* 拥堵/偏忙热点核心：贴合实时人群聚集簇中心的径向热力羽化光晕 */}
      {showHotspot && (
        <mesh
          ref={hotspotMeshRef}
          position={[entry.clusterCenter[0], 0.062, entry.clusterCenter[1]]}
          rotation={[-Math.PI / 2, 0, 0]}
          renderOrder={4}
        >
          <planeGeometry args={[entry.hotspotRadiusM * 2.4, entry.hotspotRadiusM * 2.4]} />
          <meshBasicMaterial
            ref={hotspotMatRef}
            map={radialTexture}
            color={entry.fillHex}
            transparent
            opacity={entry.tier === 'congested' ? 0.46 : 0.26}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-2}
          />
        </mesh>
      )}
    </group>
  );
}

export interface ZoneDensityOverlay3DProps {
  model: ZoneDensityOverlayModel;
  visible: boolean;
  selectedZoneId?: string;
  reducedMotion?: boolean;
  onSelectZone: (zoneId: string) => void;
}

export function ZoneDensityOverlay3D({
  model,
  visible,
  selectedZoneId,
  reducedMotion = false,
  onSelectZone,
}: ZoneDensityOverlay3DProps): React.JSX.Element | null {
  const radialTexture = useMemo(() => createRadialHeatTexture(), []);

  useEffect(() => {
    return () => {
      radialTexture?.dispose();
    };
  }, [radialTexture]);

  if (!visible || model.zones.length === 0) return null;

  return (
    <group name="zone-density-overlay-3d">
      {model.zones.map((entry) => (
        <ZoneDensityPatch
          key={entry.zoneId}
          entry={entry}
          selected={selectedZoneId === entry.zoneId}
          reducedMotion={reducedMotion}
          radialTexture={radialTexture}
          onSelect={onSelectZone}
        />
      ))}
    </group>
  );
}
