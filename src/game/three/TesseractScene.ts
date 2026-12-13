import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FACTIONS, FACTION_META, TUNING, isPressureSkill, type FactionId } from '../tuning';
import type { GameEvent, MatchSnapshot } from '../types';
import {
  animateAthleteRig,
  createAthleteRig,
  createSharedAthleteMaterials,
  getContactShadowTexture,
  type AthleteRig,
} from './athleteModels';
import { buildTesseractStadium, type StadiumHandles } from './stadiumBuilder';

interface BurstEffect {
  mesh: THREE.Mesh;
  active: boolean;
  age: number;
  maxAge: number;
  maxScale: number;
}

const _tempColor = new THREE.Color();

export function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class TesseractScene {
  public readonly isSoftwareGl: boolean;
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private stadium: StadiumHandles;

  private athleteRigs = new Map<string, AthleteRig>();
  private ballGroup: THREE.Group;
  private ballMesh: THREE.Mesh;
  private ballShadow: THREE.Mesh;
  private ballHalo: THREE.Mesh;

  private selectionGroup: THREE.Group;
  private selectionRing: THREE.Mesh;
  private selectionChevron: THREE.Mesh;
  private aimArrowGroup: THREE.Group;

  // Locked rival reticle & tether while charging a matchup skill
  private lockReticleGroup: THREE.Group;
  private lockRing: THREE.Mesh;
  private lockDiamond: THREE.Mesh;
  private lockTetherLine: THREE.Line;
  private lockTetherPos: Float32Array;

  private restartZoneGroup: THREE.Group;
  private restartRing: THREE.Mesh;
  private restartDome: THREE.Mesh;

  private bursts: BurstEffect[] = [];
  private wallFlashTimers = new Map<number, number>();

  private disposed = false;
  private elapsedSec = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
    });

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b111b);
    this.scene.fog = new THREE.FogExp2(0x0b111b, 0.0048);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 1, 260);
    this.updateCameraForViewport(container.clientWidth || 1280, container.clientHeight || 720);

    const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x143326, 0.82);
    hemiLight.position.set(0, 60, 0);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff4e0, 1.55);
    keyLight.position.set(22, 56, 26);
    keyLight.castShadow = !this.isSoftwareGl;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 130;
    const d = 44;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.03;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.65);
    rimLight.position.set(-28, 34, -36);
    this.scene.add(rimLight);

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.stadium = buildTesseractStadium(maxAniso, !this.isSoftwareGl);
    this.scene.add(this.stadium.group);

    const sharedMats = createSharedAthleteMaterials();
    for (const f of FACTIONS) {
      for (let idx = 0; idx < TUNING.SQUAD_SIZE; idx++) {
        const id = `${f}_${idx}`;
        const rig = createAthleteRig(f, idx === 0, sharedMats, !this.isSoftwareGl);
        this.athleteRigs.set(id, rig);
        this.scene.add(rig.root);
      }
    }

    // Ball + shadow + halo
    this.ballGroup = new THREE.Group();
    const ballGeo = new THREE.IcosahedronGeometry(TUNING.BALL_RADIUS, 1);
    const ballMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.2,
      emissive: 0xe2e8f0,
      emissiveIntensity: 0.25,
      flatShading: true,
    });
    this.ballMesh = new THREE.Mesh(ballGeo, ballMat);
    this.ballMesh.castShadow = !this.isSoftwareGl;
    const seamWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(ballGeo, 15),
      new THREE.LineBasicMaterial({ color: 0x0f172a }),
    );
    this.ballMesh.add(seamWire);
    this.ballGroup.add(this.ballMesh);
    this.scene.add(this.ballGroup);

    const bShadowGeo = new THREE.CircleGeometry(TUNING.BALL_RADIUS * 1.45, 16);
    bShadowGeo.rotateX(-Math.PI / 2);
    this.ballShadow = new THREE.Mesh(
      bShadowGeo,
      new THREE.MeshBasicMaterial({
        map: getContactShadowTexture(),
        transparent: true,
        depthWrite: false,
        opacity: 0.82,
      }),
    );
    this.ballShadow.position.y = 0.04;
    this.scene.add(this.ballShadow);

    const bHaloGeo = new THREE.RingGeometry(TUNING.BALL_RADIUS * 1.35, TUNING.BALL_RADIUS * 1.78, 20);
    bHaloGeo.rotateX(-Math.PI / 2);
    this.ballHalo = new THREE.Mesh(
      bHaloGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.ballHalo.position.y = 0.06;
    this.scene.add(this.ballHalo);

    // Selected Athlete Indicator
    this.selectionGroup = new THREE.Group();
    const selRingGeo = new THREE.RingGeometry(1.25, 1.62, 24);
    selRingGeo.rotateX(-Math.PI / 2);
    this.selectionRing = new THREE.Mesh(
      selRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    );
    this.selectionRing.position.y = 0.08;
    this.selectionGroup.add(this.selectionRing);

    const chevGeo = new THREE.ConeGeometry(0.45, 0.85, 4);
    chevGeo.rotateX(Math.PI);
    this.selectionChevron = new THREE.Mesh(
      chevGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    this.selectionChevron.position.y = 3.55;
    this.selectionGroup.add(this.selectionChevron);

    this.aimArrowGroup = new THREE.Group();
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 1.35);
    arrowShape.lineTo(0.55, 0.35);
    arrowShape.lineTo(0.22, 0.35);
    arrowShape.lineTo(0.22, -0.35);
    arrowShape.lineTo(-0.22, -0.35);
    arrowShape.lineTo(-0.22, 0.35);
    arrowShape.lineTo(-0.55, 0.35);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateX(Math.PI / 2);
    const arrowMesh = new THREE.Mesh(
      arrowGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.86,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    arrowMesh.position.set(0, 0.1, 2.35);
    this.aimArrowGroup.add(arrowMesh);
    this.selectionGroup.add(this.aimArrowGroup);
    this.scene.add(this.selectionGroup);

    // Locked Rival Target Reticle & Tether Line (visible while charging a matchup skill!)
    this.lockReticleGroup = new THREE.Group();
    const lockRingGeo = new THREE.RingGeometry(1.45, 1.85, 4);
    lockRingGeo.rotateX(-Math.PI / 2);
    this.lockRing = new THREE.Mesh(
      lockRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    );
    this.lockRing.position.y = 0.11;

    this.lockDiamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.42, 0),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    this.lockDiamond.position.y = 3.45;
    this.lockReticleGroup.add(this.lockRing, this.lockDiamond);
    this.lockReticleGroup.visible = false;
    this.scene.add(this.lockReticleGroup);

    this.lockTetherPos = new Float32Array(6);
    const tetherGeo = new THREE.BufferGeometry();
    tetherGeo.setAttribute('position', new THREE.BufferAttribute(this.lockTetherPos, 3));
    this.lockTetherLine = new THREE.Line(
      tetherGeo,
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
      }),
    );
    this.lockTetherLine.visible = false;
    this.scene.add(this.lockTetherLine);

    // Restart Protection Zone
    this.restartZoneGroup = new THREE.Group();
    const rzRingGeo = new THREE.RingGeometry(
      TUNING.RESTART_ZONE_RADIUS - 0.35,
      TUNING.RESTART_ZONE_RADIUS,
      36,
    );
    rzRingGeo.rotateX(-Math.PI / 2);
    this.restartRing = new THREE.Mesh(
      rzRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.restartRing.position.y = 0.08;

    const rzDomeGeo = new THREE.CylinderGeometry(
      TUNING.RESTART_ZONE_RADIUS,
      TUNING.RESTART_ZONE_RADIUS,
      1.6,
      24,
      1,
      true,
    );
    this.restartDome = new THREE.Mesh(
      rzDomeGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.restartDome.position.y = 0.8;
    this.restartZoneGroup.add(this.restartRing, this.restartDome);
    this.restartZoneGroup.visible = false;
    this.scene.add(this.restartZoneGroup);

    // Pooled 3D Impact Burst Rings
    const burstGeo = new THREE.RingGeometry(0.45, 0.92, 18);
    burstGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(burstGeo, mat);
      mesh.position.y = 0.14;
      mesh.visible = false;
      this.scene.add(mesh);
      this.bursts.push({ mesh, active: false, age: 0, maxAge: 0.4, maxScale: 4 });
    }

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
  }

  public resize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.updateCameraForViewport(w, h);
    this.renderer.setSize(w, h, false);
  }

  private updateCameraForViewport(width: number, height: number): void {
    const aspect = width / Math.max(1, height);
    this.camera.aspect = aspect;
    const distScale = aspect < 1.35 ? Math.min(1.65, 1.35 / Math.max(0.55, aspect)) : 1.0;
    this.camera.fov = 40;
    this.camera.position.set(0, 56 * distScale, 50 * distScale);
    this.camera.lookAt(0, 0, 2.2);
    this.camera.updateProjectionMatrix();
  }

  public spawnBurst(x: number, z: number, colorHex: number, maxScale = 4.5, maxAge = 0.42): void {
    const slot = this.bursts.find((b) => !b.active) ?? this.bursts[0];
    slot.active = true;
    slot.age = 0;
    slot.maxAge = maxAge;
    slot.maxScale = maxScale;
    slot.mesh.position.set(x, 0.14, z);
    slot.mesh.scale.setScalar(0.5);
    slot.mesh.visible = true;
    const mat = slot.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(colorHex);
    mat.opacity = 0.92;
  }

  public processVisualEvents(events: GameEvent[]): void {
    for (const ev of events) {
      if (ev.kind === 'wall_bank' && ev.wallEdge !== undefined) {
        this.wallFlashTimers.set(ev.wallEdge, 0.32);
        this.spawnBurst(ev.x, ev.z, 0xe2e8f0, 2.8, 0.25);
      } else if (ev.kind === 'clash_reversal') {
        const col = ev.faction ? FACTION_META[ev.faction].accentNum : 0xffffff;
        this.spawnBurst(ev.x, ev.z, col, 6.6, 0.52);
      } else if (ev.kind === 'clash_pressure') {
        const col = ev.faction ? FACTION_META[ev.faction].colorNum : 0xfbbf24;
        this.spawnBurst(ev.x, ev.z, col, 4.6, 0.38);
      } else if (ev.kind === 'clash_intercept') {
        this.spawnBurst(ev.x, ev.z, 0xf43f5e, 5.2, 0.4);
      } else if (ev.kind === 'clash_rps') {
        const col = ev.faction ? FACTION_META[ev.faction].colorNum : 0xffffff;
        this.spawnBurst(ev.x, ev.z, col, 5.4, 0.45);
      } else if (ev.kind === 'clash_trade') {
        this.spawnBurst(ev.x, ev.z, 0xffffff, 5.0, 0.42);
      } else if (ev.kind === 'clash_uncontested') {
        const col = ev.faction ? FACTION_META[ev.faction].colorNum : 0xf8fafc;
        this.spawnBurst(ev.x, ev.z, col, 3.6, 0.34);
      } else if (ev.kind === 'sig_cancel') {
        this.spawnBurst(ev.x, ev.z, 0x94a3b8, 2.2, 0.25);
      } else if (ev.kind === 'goal') {
        const col = ev.faction ? FACTION_META[ev.faction].colorNum : 0xffffff;
        this.spawnBurst(ev.x, ev.z, col, 11.5, 0.85);
      } else if (ev.kind === 'poke') {
        this.spawnBurst(ev.x, ev.z, 0xf8fafc, 2.0, 0.22);
      }
    }
  }

  public syncAndRender(
    snapshot: MatchSnapshot,
    localFaction: FactionId | null,
    dt: number,
  ): void {
    if (this.disposed) return;
    this.elapsedSec += dt;

    this.stadium.tesseractCrown.rotation.y = this.elapsedSec * 0.04;

    for (const a of snapshot.athletes) {
      const rig = this.athleteRigs.get(a.id);
      if (rig) {
        animateAthleteRig(rig, a, this.elapsedSec);
      }
    }

    // Update Ball & Ground Contact Shadow
    const b = snapshot.ball;
    this.ballGroup.position.set(b.x, b.y, b.z);
    const ballSpeed = Math.hypot(b.vx, b.vz);
    if (ballSpeed > 0.2) {
      this.ballMesh.rotation.x += (b.vz * dt) / TUNING.BALL_RADIUS;
      this.ballMesh.rotation.z -= (b.vx * dt) / TUNING.BALL_RADIUS;
    }

    this.ballShadow.position.set(b.x, 0.04, b.z);
    const heightScale = Math.max(0.45, 1 - (b.y - TUNING.BALL_RADIUS) * 0.09);
    this.ballShadow.scale.setScalar(heightScale);
    (this.ballShadow.material as THREE.MeshBasicMaterial).opacity = 0.82 * heightScale;

    this.ballHalo.position.set(b.x, 0.06, b.z);
    const haloMat = this.ballHalo.material as THREE.MeshBasicMaterial;
    if (b.isGroundPass && b.livePassOriginFaction) {
      haloMat.color.setHex(FACTION_META[b.livePassOriginFaction].accentNum);
    } else if (b.lastTouchFaction) {
      haloMat.color.setHex(FACTION_META[b.lastTouchFaction].colorNum);
    } else {
      haloMat.color.setHex(0xffffff);
    }
    this.ballHalo.scale.setScalar(1 + Math.sin(this.elapsedSec * 6) * 0.08);

    // Selected Athlete Indicator
    const mgr = localFaction ? snapshot.managers[localFaction] : null;
    const selected = mgr
      ? snapshot.athletes.find((a) => a.id === mgr.selectedAthleteId) ?? null
      : null;

    if (selected && mgr && selected.benchedTimer <= 0) {
      this.selectionGroup.visible = true;
      this.selectionGroup.position.set(selected.x, 0, selected.z);
      const col = FACTION_META[mgr.faction].colorNum;
      (this.selectionRing.material as THREE.MeshBasicMaterial).color.setHex(col);
      (this.selectionChevron.material as THREE.MeshBasicMaterial).color.setHex(
        FACTION_META[mgr.faction].accentNum,
      );
      this.selectionChevron.position.y = 3.55 + Math.sin(this.elapsedSec * 7) * 0.22;
      this.aimArrowGroup.rotation.y = Math.atan2(mgr.aimX, mgr.aimZ);
    } else {
      this.selectionGroup.visible = false;
    }

    // Locked Rival Reticle & Tether Line while charging (or executing a locked skill)
    const activeTargetId =
      mgr?.lockedTargetId ?? (selected && selected.actionPhase !== 'none' ? selected.actionTargetId : null);
    const activeSkill =
      mgr?.lockedSkill ??
      (selected && selected.actionType !== 'none' && selected.actionType !== 'poke' && selected.actionType !== 'standard_clash'
        ? selected.actionType
        : null);
    const lockedTarget = activeTargetId
      ? snapshot.athletes.find((a) => a.id === activeTargetId) ?? null
      : null;

    if (selected && lockedTarget && activeSkill && lockedTarget.benchedTimer <= 0) {
      this.lockReticleGroup.visible = true;
      this.lockReticleGroup.position.set(lockedTarget.x, 0, lockedTarget.z);
      this.lockRing.rotation.z = this.elapsedSec * 2.8;
      this.lockDiamond.rotation.y = this.elapsedSec * 4.0;
      this.lockDiamond.position.y = 3.45 + Math.sin(this.elapsedSec * 9) * 0.2;

      const isPress = isPressureSkill(activeSkill);
      const reticleColor = selected.chargeReady
        ? 0xffffff
        : isPress
          ? FACTION_META[selected.faction].colorNum
          : FACTION_META[lockedTarget.faction].accentNum;

      (this.lockRing.material as THREE.MeshBasicMaterial).color.setHex(reticleColor);
      (this.lockDiamond.material as THREE.MeshBasicMaterial).color.setHex(reticleColor);

      this.lockTetherLine.visible = true;
      this.lockTetherPos[0] = selected.x;
      this.lockTetherPos[1] = 0.25;
      this.lockTetherPos[2] = selected.z;
      this.lockTetherPos[3] = lockedTarget.x;
      this.lockTetherPos[4] = 0.25;
      this.lockTetherPos[5] = lockedTarget.z;
      (this.lockTetherLine.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.lockTetherLine.material as THREE.LineBasicMaterial).color.setHex(reticleColor);
    } else {
      this.lockReticleGroup.visible = false;
      this.lockTetherLine.visible = false;
    }

    // Highlight aimed rival goal
    for (const f of FACTIONS) {
      const h = this.stadium.aimedGoalHighlights[f];
      const isAimed = Boolean(mgr && mgr.aimedGoalFaction === f);
      h.visible = isAimed;
      if (isAimed) {
        h.position.y = Math.sin(this.elapsedSec * 9) * 0.24;
      }
    }

    // Restart Protection Zone
    if (snapshot.restartProtectionTimer > 0 && snapshot.restartFaction) {
      this.restartZoneGroup.visible = true;
      this.restartZoneGroup.position.set(snapshot.restartCenterX, 0, snapshot.restartCenterZ);
      const col = FACTION_META[snapshot.restartFaction].colorNum;
      (this.restartRing.material as THREE.MeshBasicMaterial).color.setHex(col);
      (this.restartDome.material as THREE.MeshBasicMaterial).color.setHex(col);
      const fade = Math.min(1, snapshot.restartProtectionTimer * 0.8);
      (this.restartRing.material as THREE.MeshBasicMaterial).opacity = 0.72 * fade;
      (this.restartDome.material as THREE.MeshBasicMaterial).opacity = 0.14 * fade;
    } else {
      this.restartZoneGroup.visible = false;
    }

    // Wall rebound flashes
    for (const [edgeIdx, mat] of this.stadium.wallBumperMats.entries()) {
      const t = this.wallFlashTimers.get(edgeIdx) ?? 0;
      if (t > 0) {
        const next = Math.max(0, t - dt);
        this.wallFlashTimers.set(edgeIdx, next);
        const k = next / 0.32;
        mat.emissiveIntensity = 0.25 + k * 2.2;
        _tempColor.setHex(0xffffff).lerp(new THREE.Color(0x64748b), 1 - k);
        mat.color.copy(_tempColor);
      } else {
        const goalF = edgeIdx === 0 ? 'scissors' : edgeIdx === 2 ? 'paper' : edgeIdx === 4 ? 'rock' : null;
        mat.color.setHex(goalF ? FACTION_META[goalF].colorNum : 0x64748b);
        mat.emissiveIntensity = goalF ? 0.45 : 0.2;
      }
    }

    // Pooled 3D burst rings
    for (const burst of this.bursts) {
      if (!burst.active) continue;
      burst.age += dt;
      if (burst.age >= burst.maxAge) {
        burst.active = false;
        burst.mesh.visible = false;
        continue;
      }
      const p = burst.age / burst.maxAge;
      const eased = 1 - Math.pow(1 - p, 3);
      burst.mesh.scale.setScalar(0.5 + eased * burst.maxScale);
      (burst.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.88;
    }

    this.renderer.render(this.scene, this.camera);
  }

  public getGlContext(): WebGL2RenderingContext | null {
    return this.renderer.getContext() as WebGL2RenderingContext | null;
  }

  public dispose(): void {
    this.disposed = true;
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material?.dispose();
        }
      }
    });
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
