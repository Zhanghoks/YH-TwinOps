import type {SameSkuFillRequest} from './sameSkuFill';
import { ReplacementPilotPreview, isReplacementPilotFixture } from './ReplacementPilotPreview';
import { F032TrialPreview } from './F032TrialPreview';
import { isDenseF032Fixture } from './f032Replacement';
import { buildCityFacadePixels,hasCityFacade } from './cityFacade';
import { buildUrbanFabric } from './urbanFabric';
import { detailPartsAtLod, fixtureDetailLod, distantBoxSides, visibleBoxFaceIndices, type BoxSides, type DetailLod } from './detailLod';
import { buildCityContext } from './cityContext';
import { buildExteriorArchitecture } from './exteriorArchitecture';
/** Original procedural teaching assets: geometry is a skin, StoreLayout remains authoritative. */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Fixture, StoreLayout } from '@yh/contracts';
import { buildFixtureDetail, type DetailPart, type DetailFixtureShape } from './detailGeometry';
import { buildStoreArchitecture, type ArchitecturePart } from './storeArchitecture';
import { buildReferenceArchitecture } from './referenceArchitecture';
import { buildBuildingEnvelope, type RoofMode } from './buildingEnvelope';
import { buildSurfacePixels, type SurfaceKind } from './materialSurface';

interface Instance { part: DetailPart; fixture: DetailFixtureShape; selectable: boolean }
const MATERIALS = ['metal', 'wood', 'glass', 'product', 'label', 'rubber', 'produceBed'] as const;


/** Shared per batch, not per item; no extra meshes, materials or draw calls. */
function useSurfaceMaps(kind: SurfaceKind | undefined, repeatX = 1, repeatY = 1) {
  const maps = useMemo(() => {
    if (kind === undefined) return undefined;
    const pixels = buildSurfacePixels(kind);
    const make = (bytes: Uint8Array, srgb: boolean): THREE.DataTexture => {
      const texture = new THREE.DataTexture(bytes, pixels.width, pixels.height, THREE.RGBAFormat);
      texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeatX, repeatY);
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.needsUpdate = true;
      return texture;
    };
    return { color: make(pixels.color, true), roughness: make(pixels.roughness, false), bump: make(pixels.heightMap, false) };
  }, [kind, repeatX, repeatY]);
  useEffect(() => {
    if (maps === undefined) return;
    // Effect replay can reuse the CPU arrays after a renderer has released its GPU copies.
    for (const texture of Object.values(maps)) texture.needsUpdate = true;
    return () => { for (const texture of Object.values(maps)) texture.dispose(); };
  }, [maps]);
  return maps;
}

function Batch({ instances, primitive, material, onSelect, lod, boxSides }: {
  instances: Instance[];
  lod: DetailLod;
  boxSides?: BoxSides;
  primitive: DetailPart['primitive'];
  material: DetailPart['material'];
  onSelect: (id: string) => void;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const visibleBox=useMemo(()=>{
    if(!boxSides)return undefined;
    const geometry=new THREE.BoxGeometry(1,1,1);
    const indices=geometry.index!;
    geometry.setIndex(visibleBoxFaceIndices(boxSides).flatMap(face=>Array.from({length:6},(_,i)=>indices.getX(face*6+i))));
    geometry.clearGroups();
    return geometry;
  },[boxSides]);
  useEffect(()=>()=>visibleBox?.dispose(),[visibleBox]);

  const surfaceKind: SurfaceKind | undefined = material === 'produceBed' ? 'produceBed' : material === 'wood' ? 'wood' : material === 'metal' ? 'brushedMetal' : material === 'product' ? (primitive === 'sphere' ? 'produce' : 'packaging') : undefined;
  const surface = useSurfaceMaps(surfaceKind);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (mesh === null) return;
    const transform = new THREE.Object3D();
    const local = new THREE.Vector3();
    const color = new THREE.Color();
    instances.forEach(({ part, fixture: f }, index) => {
      local.set(...part.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), f.rotationY);
      transform.position.set(f.x + local.x, f.y + local.y, f.z + local.z);
      transform.rotation.set(0, f.rotationY, 0);
      transform.scale.set(...part.size);
      transform.updateMatrix();
      mesh.setMatrixAt(index, transform.matrix);
      mesh.setColorAt(index, color.set(part.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [instances]);
  const click = (event: ThreeEvent<MouseEvent>): void => {
    const instance = event.instanceId === undefined ? undefined : instances[event.instanceId];
    if (instance === undefined) return;
    event.stopPropagation();
    if (!instance.selectable) return;
    onSelect(instance.fixture.fixtureId);
  };
  const isGlass = material === 'glass';
  const isMetal = material === 'metal';
  const roughnessVal = surface
    ? (isMetal ? 0.68 : material === 'product' ? 0.72 : material === 'wood' ? 0.85 : 0.92)
    : isGlass
      ? 0.07
      : material === 'rubber'
        ? 0.88
        : material === 'label'
          ? 0.32
          : 0.64;
  const metalnessVal = isMetal ? 0.66 : isGlass ? 0.05 : material === 'product' ? 0.06 : 0.02;
  const envIntensity = isGlass ? 1.55 : isMetal ? 1.25 : material === 'product' ? 0.95 : 0.78;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, instances.length]} castShadow={!isGlass && material !== 'product'} receiveShadow onPointerDown={click}>
      {primitive === 'box' ? visibleBox ? <primitive object={visibleBox} attach="geometry"/> : <boxGeometry args={[1, 1, 1]} /> : lod === 'far' ? <sphereGeometry args={[0.5, 10, 8]} /> : <sphereGeometry args={[0.5, 14, 10]} />}
      {isGlass ? (
        <meshPhysicalMaterial
          roughness={0.07}
          metalness={0.05}
          clearcoat={1}
          clearcoatRoughness={0.06}
          reflectivity={0.92}
          envMapIntensity={1.55}
          transparent
          opacity={0.30}
          depthWrite={false}
        />
      ) : (
        <meshStandardMaterial
          map={surface?.color ?? null}
          roughnessMap={surface?.roughness ?? null}
          bumpMap={surface?.bump ?? null}
          bumpScale={material === 'produceBed' ? 0.048 : material === 'wood' ? 0.018 : isMetal ? 0.004 : 0.004}
          roughness={roughnessVal}
          metalness={metalnessVal}
          envMapIntensity={envIntensity}
        />
      )}
    </instancedMesh>
  );
}

export const DetailedFixtures = memo(function DetailedFixtures({ fixtures, decorations = [], selectedId, onSelect, compactFaces = false, stocked = true, f032Trial = false, pilotTrials = [], fillRequest }: {
  fixtures: Fixture[]; decorations?: DetailFixtureShape[]; selectedId?: string; compactFaces?: boolean; stocked?: boolean; f032Trial?: boolean; pilotTrials?: readonly string[]; fillRequest?:SameSkuFillRequest; onSelect: (id: string) => void;
}) {
  const camera=useThree(state=>state.camera);
  const pilotFixtures=useMemo(()=>fixtures.filter(f=>pilotTrials.includes(f.fixtureId)&&isReplacementPilotFixture(f)),[fixtures,pilotTrials]);
  // Cache full component construction across camera and selection changes.
  const sources=useMemo(()=>[
    ...fixtures.filter(f=>!(f032Trial&&isDenseF032Fixture(f))&&!pilotFixtures.includes(f)).map(fixture=>({fixture,parts:buildFixtureDetail(fixture, { stocked }),farParts:buildFixtureDetail(fixture, { stocked, lod: 'far' }),selectable:true})),
    ...decorations.map(fixture=>({fixture,parts:buildFixtureDetail(fixture, { stocked }),farParts:buildFixtureDetail(fixture, { stocked, lod: 'far' }),selectable:false})),
  ],[fixtures,decorations,stocked,f032Trial,pilotFixtures]);
  const [levels,setLevels]=useState<Record<string,DetailLod>>({});
  const [sides,setSides]=useState<Record<string,BoxSides|undefined>>({});
  const lastCamera=useRef(new THREE.Vector3(Infinity,Infinity,Infinity));
  const lastCompact=useRef(compactFaces);
  useFrame(({camera})=>{
    if(lastCamera.current.distanceToSquared(camera.position)<1e-8&&lastCompact.current===compactFaces)return;
    lastCompact.current=compactFaces;
    lastCamera.current.copy(camera.position);
    const position:readonly[number,number,number]=[camera.position.x,camera.position.y,camera.position.z];
    let changed=false;
    const next:Record<string,DetailLod>={};
    const nextSides:Record<string,BoxSides|undefined>={};
    for(const {fixture} of sources){const old=levels[fixture.fixtureId]??'near';const lod=fixtureDetailLod(old,position,fixture);next[fixture.fixtureId]=lod;const side=compactFaces?distantBoxSides(position,fixture):undefined;nextSides[fixture.fixtureId]=side;if(lod!==old||side!==sides[fixture.fixtureId])changed=true;}
    if(changed){setLevels(next);setSides(nextSides);}
  });
  const batches = useMemo(() => {
    const all=sources.flatMap(({fixture,parts,farParts,selectable})=>{
      const itemLod=fixtureDetailLod(levels[fixture.fixtureId]??'near',[camera.position.x,camera.position.y,camera.position.z],fixture,fixture.fixtureId===selectedId);
      return detailPartsAtLod(itemLod === 'far' ? farParts : parts,itemLod).map(part=>({fixture,part,selectable,lod:itemLod,boxSides:compactFaces&&itemLod==='far'&&part.primitive==='box'&&part.material!=='glass'?distantBoxSides([camera.position.x,camera.position.y,camera.position.z],fixture):undefined}));
    });
    return (['near','far'] as const).flatMap(batchLod=>MATERIALS.flatMap(material=>(['box','sphere'] as const).flatMap(primitive=>
      ([undefined,'pp','pn','np','nn'] as const).map(boxSides=>({
        material,primitive,lod:batchLod,boxSides,instances:all.filter(item=>item.lod===batchLod&&item.part.material===material&&item.part.primitive===primitive&&item.boxSides===boxSides),
      }))
    ))).filter(({instances})=>instances.length>0);
  }, [sources,levels,sides,selectedId,camera,compactFaces]);
  const trialFixture=f032Trial?fixtures.find(isDenseF032Fixture):undefined;
  const selected = fixtures.find((f) => f.fixtureId === selectedId && f!==trialFixture && !pilotFixtures.includes(f));
  return <group>
    {pilotFixtures.map(f=><ReplacementPilotPreview fillRequest={f.fixtureId==='F077'?fillRequest:undefined} key={f.fixtureId} fixture={f} stocked={stocked||(f.fixtureId==='F077'&&!!fillRequest)} selected={selectedId===f.fixtureId} onSelect={onSelect}/>)}
    {trialFixture && <F032TrialPreview fixture={trialFixture} stocked={stocked} selected={selectedId===trialFixture.fixtureId} onSelect={onSelect}/>}
    {batches.map((batch) => <Batch key={`${batch.lod}-${batch.material}-${batch.primitive}-${batch.boxSides}`} {...batch} onSelect={onSelect} />)}
    {selected !== undefined && <group position={[selected.x, selected.y + selected.heightM / 2, selected.z]} rotation={[0, selected.rotationY, 0]}>
      <mesh>
        <boxGeometry args={[selected.widthM + 0.06, selected.heightM + 0.06, selected.depthM + 0.06]} />
        <meshBasicMaterial color="#f59e0b" wireframe />
      </mesh>
    </group>}
  </group>;
});

type ArchFinish = 'standard' | 'metal' | 'glossy' | 'foliage';

function classifyArchFinish(part: ArchitecturePart): ArchFinish {
  const id = part.id;
  if (id.includes('parked-car-') || id.includes('truck-') || id.includes('car-') || id.includes('brand-badge') || id.includes('sign-board')) {
    return 'glossy';
  }
  if (
    id.includes('canopy') ||
    id.includes('fascia') ||
    id.includes('hvac') ||
    id.includes('steel') ||
    id.includes('rail') ||
    id.includes('post') ||
    id.includes('mullion') ||
    id.includes('frame') ||
    id.includes('skylight') ||
    id.includes('cart-bay') ||
    id.includes('rack') ||
    id.includes('lamp')
  ) {
    return 'metal';
  }
  if (id.includes('tree') || id.includes('shrub') || id.includes('green') || id.includes('foliage') || id.includes('canopy-crown')) {
    return 'foliage';
  }
  return 'standard';
}

function ArchitectureBatch({ parts, primitive, transparent, emissive, facade, finish }: { facade: boolean; finish: ArchFinish; parts: ArchitecturePart[]; primitive: 'box' | 'sphere'; transparent: boolean; emissive: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const facadeMap = useMemo(() => {
    if (!facade) return null;
    const t = new THREE.DataTexture(buildCityFacadePixels(), 128, 128, THREE.RGBAFormat);
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  }, [facade]);
  useEffect(() => () => facadeMap?.dispose(), [facadeMap]);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const transform = new THREE.Object3D();
    const color = new THREE.Color();
    parts.forEach((part, i) => {
      transform.position.set(...part.position);
      transform.scale.set(...part.size);
      transform.updateMatrix();
      ref.current?.setMatrixAt(i, transform.matrix);
      ref.current?.setColorAt(i, color.set(part.color));
    });
    ref.current.instanceMatrix.needsUpdate = true;
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true;
    ref.current.computeBoundingSphere();
  }, [parts]);
  const roughness = finish === 'glossy' ? 0.20 : finish === 'metal' ? 0.32 : finish === 'foliage' ? 0.74 : 0.60;
  const metalness = finish === 'glossy' ? 0.44 : finish === 'metal' ? 0.66 : finish === 'foliage' ? 0.02 : 0.12;
  const envMapIntensity = finish === 'glossy' ? 1.45 : finish === 'metal' ? 1.3 : finish === 'foliage' ? 0.52 : 0.78;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, parts.length]} castShadow={!transparent && !emissive} receiveShadow={!emissive}>
      {primitive === 'sphere' ? <sphereGeometry args={[0.5, 14, 10]} /> : <boxGeometry args={[1, 1, 1]} />}
      {facade ? (
        <meshStandardMaterial map={facadeMap} roughness={0.28} metalness={0.40} envMapIntensity={1.4} />
      ) : transparent ? (
        <meshPhysicalMaterial
          roughness={0.07}
          metalness={0.08}
          clearcoat={1}
          clearcoatRoughness={0.06}
          reflectivity={0.92}
          envMapIntensity={1.6}
          transparent
          opacity={0.30}
          depthWrite={false}
        />
      ) : finish === 'glossy' ? (
        <meshPhysicalMaterial
          roughness={roughness}
          metalness={metalness}
          clearcoat={0.85}
          clearcoatRoughness={0.14}
          envMapIntensity={envMapIntensity}
          emissive={emissive ? '#ffdca0' : '#000000'}
          emissiveIntensity={emissive ? 0.82 : 0}
        />
      ) : (
        <meshStandardMaterial
          roughness={roughness}
          metalness={metalness}
          envMapIntensity={envMapIntensity}
          emissive={emissive ? '#ffdca0' : '#000000'}
          emissiveIntensity={emissive ? 0.82 : 0}
        />
      )}
    </instancedMesh>
  );
}

/** Legacy shell/exterior ID prefixes superseded by 1:1 buildingEnvelope on the reference store. */
const LEGACY_ENVELOPE_PREFIXES = [
  'entrance-cart-rack',
  'front-fascia',
  'front-warm-light',
  'side-',
  'rear-service-plinth',
  'rear-warm-cove',
  'rear-lamp-',
  'planter-',
  'shrub-',
  'entrance-planter-',
  'entry-canopy',
  'entry-fascia',
  'entry-light',
  'entry-post-',
  'site-road-side-1',
  'side-dash-1-',
  'site-parking',
  'parking-line-',
  'parked-car-',
  'tree-east-',
  'streetlamp-1-',
  'streetlamp-head-1-',
] as const;

function keepForReferenceEnvelope(part: ArchitecturePart): boolean {
  if (/^front-\d+-/.test(part.id)) return false;
  return !LEGACY_ENVELOPE_PREFIXES.some((prefix) => part.id.startsWith(prefix));
}

/** Perimeter-only architectural context, never added to business collision geometry. */
export const StoreEnvelope = memo(function StoreEnvelope({
  layout,
  center,
  reference = false,
  roofMode = 'cutaway',
}: {
  layout: StoreLayout;
  center: readonly [number, number];
  reference?: boolean;
  roofMode?: RoofMode;
}) {
  const w = layout.widthM;
  const d = layout.depthM;
  const floorSurface = useSurfaceMaps(reference ? 'floorTile' : undefined, w / 2, d / 2);
  const signTexture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1024; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#b82d38'; ctx.fillRect(0, 0, 1024, 128);
      ctx.fillStyle = '#fff8ed'; ctx.font = '600 64px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('YH · 合成教学门店', 512, 64);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }, []);
  useEffect(() => () => signTexture.dispose(), [signTexture]);
  const batches = useMemo(() => {
    const shell = buildStoreArchitecture(w, d, reference ? { entranceCenterX: -22.5, entranceWidthM: 23, neutralFacade: true } : {});
    const exterior = buildExteriorArchitecture(w, d, reference ? -22.5 : 0);
    const envelopeParts = reference ? buildBuildingEnvelope(w, d, { entryX: -22.5, roofMode }) : [];
    const interiorParts = reference
      ? [...shell.filter(keepForReferenceEnvelope), ...buildReferenceArchitecture(layout.fixtures)]
      : shell;
    const filteredExterior = reference ? exterior.filter(keepForReferenceEnvelope) : exterior;
    const parts = [
      ...interiorParts,
      ...filteredExterior,
      ...envelopeParts,
      ...buildCityContext(w, d),
      ...buildUrbanFabric(w, d),
    ];
    const finishes: readonly ArchFinish[] = ['standard', 'metal', 'glossy', 'foliage'];
    return (['box', 'sphere'] as const)
      .flatMap((primitive) =>
        [false, true].flatMap((transparent) =>
          [false, true].flatMap((emissive) =>
            [false, true].flatMap((facade) =>
              finishes.map((finish) => ({
                primitive,
                transparent,
                emissive,
                facade,
                finish,
                parts: parts.filter((p) => {
                  const isFacade = hasCityFacade(p.id);
                  const partFinish = isFacade || p.transparent ? 'standard' : classifyArchFinish(p);
                  return (
                    p.primitive === primitive &&
                    !!p.transparent === transparent &&
                    !!p.emissive === emissive &&
                    isFacade === facade &&
                    partFinish === finish
                  );
                }),
              })),
            ),
          ),
        ),
      )
      .filter((batch) => batch.parts.length > 0);
  }, [w, d, reference, roofMode, layout.fixtures]);
  return <group position={[center[0], 0, center[1]]}>
    <mesh position={[0, -.13, 0]} receiveShadow>
      <boxGeometry args={[w + .6, .24, d + .6]} /><meshStandardMaterial color={reference ? '#ecebe5' : '#e8e2d3'} roughness={.62} metalness={.05} />
    </mesh>
    {reference && <mesh position={[0, -.008, 0]} rotation={[-Math.PI / 2,0,0]} receiveShadow>
      <planeGeometry args={[w,d]} /><meshStandardMaterial color="#eee8dc" map={floorSurface?.color} roughnessMap={floorSurface?.roughness} bumpMap={floorSurface?.bump} roughness={0.44} metalness={0.08} envMapIntensity={1.22} bumpScale={.007} />
    </mesh>}
    {!reference && <>
    {Array.from({ length: Math.floor(w / 2) + 1 }, (_, i) => <mesh key={`x-${i}`} position={[-w / 2 + i * 2, .002, 0]}>
      <boxGeometry args={[.024, .005, d]} /><meshBasicMaterial color="#ded8cb" />
    </mesh>)}
    {Array.from({ length: Math.floor(d / 2) + 1 }, (_, i) => <mesh key={`z-${i}`} position={[0, .002, -d / 2 + i * 2]}>
      <boxGeometry args={[w, .005, .024]} /><meshBasicMaterial color="#ded8cb" />
    </mesh>)}
    </>}
    {!reference && <mesh position={[0, 1.8, -d / 2 - .45]} receiveShadow>
      <boxGeometry args={[w + .5, 3.6, .28]} /><meshStandardMaterial color="#e0d8c8" roughness={.8} />
    </mesh>}
    {!reference && <mesh position={[0, 2.9, d / 2 + .39]}>
      <planeGeometry args={[Math.min(w * .45, 18), .82]} /><meshBasicMaterial map={signTexture} toneMapped={false} />
    </mesh>}
    {batches.map((batch) => <ArchitectureBatch key={`${batch.primitive}-${batch.transparent}-${batch.emissive}-${batch.facade}-${batch.finish}`} {...batch} />)}
  </group>;
});
