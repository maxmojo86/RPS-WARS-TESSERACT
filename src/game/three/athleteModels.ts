import * as THREE from 'three';
import { FACTION_META, type FactionId } from '../tuning';
import type { AthleteState } from '../types';

export interface AthleteRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  leftLimb: THREE.Object3D;
  rightLimb: THREE.Object3D;
  leftLeg: THREE.Object3D;
  rightLeg: THREE.Object3D;
  head: THREE.Object3D;
  shadowMesh: THREE.Mesh;
  chargeRing: THREE.Mesh;
  activeArc: THREE.Mesh;
  recoveryRing: THREE.Mesh;
  faction: FactionId;
  isGk: boolean;
}

// Shared procedural shadow texture (created once)
let cachedShadowTex: THREE.CanvasTexture | null = null;

export function getContactShadowTexture(): THREE.CanvasTexture {
  if (cachedShadowTex) return cachedShadowTex;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.36)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedShadowTex = tex;
  return tex;
}

export interface SharedAthleteMaterials {
  rockPrimary: THREE.MeshStandardMaterial;
  rockDark: THREE.MeshStandardMaterial;
  rockAccent: THREE.MeshStandardMaterial;
  paperPrimary: THREE.MeshStandardMaterial;
  paperSheet: THREE.MeshStandardMaterial;
  paperDark: THREE.MeshStandardMaterial;
  scissorsPrimary: THREE.MeshStandardMaterial;
  scissorsBlade: THREE.MeshStandardMaterial;
  scissorsDark: THREE.MeshStandardMaterial;
  gkTrim: THREE.MeshStandardMaterial;
  shadowMat: THREE.MeshBasicMaterial;
}

export function createSharedAthleteMaterials(): SharedAthleteMaterials {
  return {
    rockPrimary: new THREE.MeshStandardMaterial({
      color: FACTION_META.rock.colorNum,
      roughness: 0.78,
      metalness: 0.12,
      flatShading: true,
    }),
    rockDark: new THREE.MeshStandardMaterial({
      color: 0x2d2420,
      roughness: 0.88,
      metalness: 0.18,
      flatShading: true,
    }),
    rockAccent: new THREE.MeshStandardMaterial({
      color: FACTION_META.rock.accentNum,
      roughness: 0.35,
      metalness: 0.45,
      emissive: 0x451a03,
      emissiveIntensity: 0.35,
      flatShading: true,
    }),
    paperPrimary: new THREE.MeshStandardMaterial({
      color: FACTION_META.paper.colorNum,
      roughness: 0.48,
      metalness: 0.08,
      flatShading: true,
    }),
    paperSheet: new THREE.MeshStandardMaterial({
      color: 0xf0f9ff,
      roughness: 0.62,
      metalness: 0.05,
      flatShading: true,
    }),
    paperDark: new THREE.MeshStandardMaterial({
      color: FACTION_META.paper.darkNum,
      roughness: 0.45,
      metalness: 0.25,
      flatShading: true,
    }),
    scissorsPrimary: new THREE.MeshStandardMaterial({
      color: FACTION_META.scissors.colorNum,
      roughness: 0.44,
      metalness: 0.28,
      flatShading: true,
    }),
    scissorsBlade: new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.18,
      metalness: 0.88,
      flatShading: true,
    }),
    scissorsDark: new THREE.MeshStandardMaterial({
      color: 0x24131d,
      roughness: 0.68,
      metalness: 0.25,
      flatShading: true,
    }),
    gkTrim: new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.25,
      metalness: 0.7,
      emissive: 0x713f12,
      emissiveIntensity: 0.35,
      flatShading: true,
    }),
    shadowMat: new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    }),
  };
}

function createScissorsBladeGeo(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(0.22, 0.08);
  shape.lineTo(0.06, 1.38);
  shape.lineTo(-0.08, 0.22);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.08,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 1,
  });
  geo.center();
  return geo;
}

function createPaperWingGeo(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(0.75, 0.35);
  shape.lineTo(0.58, -0.58);
  shape.lineTo(0, -0.35);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.05,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.015,
    bevelSegments: 1,
  });
  return geo;
}

let sharedBladeGeo: THREE.ExtrudeGeometry | null = null;
let sharedWingGeo: THREE.ExtrudeGeometry | null = null;
let sharedShadowGeo: THREE.CircleGeometry | null = null;

function getSharedGeos() {
  if (!sharedBladeGeo) sharedBladeGeo = createScissorsBladeGeo();
  if (!sharedWingGeo) sharedWingGeo = createPaperWingGeo();
  if (!sharedShadowGeo) {
    sharedShadowGeo = new THREE.CircleGeometry(1.25, 16);
    sharedShadowGeo.rotateX(-Math.PI / 2);
  }
  return { sharedBladeGeo, sharedWingGeo, sharedShadowGeo };
}

export function createAthleteRig(
  faction: FactionId,
  isGk: boolean,
  mats: SharedAthleteMaterials,
  castShadow: boolean,
): AthleteRig {
  const { sharedBladeGeo: bladeGeo, sharedWingGeo: wingGeo, sharedShadowGeo: shadowGeo } =
    getSharedGeos();

  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // Ground contact shadow right beneath athlete
  const shadowMesh = new THREE.Mesh(shadowGeo, mats.shadowMat);
  shadowMesh.position.y = 0.035;
  shadowMesh.scale.setScalar(isGk ? 1.18 : 1.0);
  root.add(shadowMesh);

  let leftLimb: THREE.Object3D;
  let rightLimb: THREE.Object3D;
  let leftLeg: THREE.Object3D;
  let rightLeg: THREE.Object3D;
  let head: THREE.Object3D;

  const gkScale = isGk ? 1.12 : 1.0;
  bodyGroup.scale.setScalar(gkScale);

  if (faction === 'rock') {
    // ROCK: Planted, broad hexagonal monolith silhouette
    const legGeo = new THREE.CylinderGeometry(0.24, 0.3, 0.72, 6);
    leftLeg = new THREE.Mesh(legGeo, mats.rockDark);
    leftLeg.position.set(-0.36, 0.36, 0);
    rightLeg = new THREE.Mesh(legGeo, mats.rockDark);
    rightLeg.position.set(0.36, 0.36, 0);

    const torso = new THREE.Mesh(
      new THREE.CylinderGeometry(0.68, 0.82, 1.05, 6),
      mats.rockPrimary,
    );
    torso.position.y = 1.16;

    // Armored chest plate facing +Z (forward in local rig space)
    const chestPlate = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.7, 0.32), mats.rockDark);
    chestPlate.position.set(0, 1.2, 0.56);
    bodyGroup.add(chestPlate);

    // Broad boulder pauldrons + heavy shield gauntlets
    const pauldronGeo = new THREE.DodecahedronGeometry(0.42, 0);
    const shieldGeo = new THREE.BoxGeometry(0.38, 0.76, 0.44);

    leftLimb = new THREE.Group();
    leftLimb.position.set(-0.88, 1.4, 0.05);
    const lPauldron = new THREE.Mesh(pauldronGeo, mats.rockPrimary);
    const lShield = new THREE.Mesh(shieldGeo, isGk ? mats.gkTrim : mats.rockDark);
    lShield.position.set(-0.08, -0.22, 0.25);
    leftLimb.add(lPauldron, lShield);

    rightLimb = new THREE.Group();
    rightLimb.position.set(0.88, 1.4, 0.05);
    const rPauldron = new THREE.Mesh(pauldronGeo, mats.rockPrimary);
    const rShield = new THREE.Mesh(shieldGeo, isGk ? mats.gkTrim : mats.rockDark);
    rShield.position.set(0.08, -0.22, 0.25);
    rightLimb.add(rPauldron, rShield);

    // Faceted monolith helm + visor
    head = new THREE.Group();
    head.position.set(0, 1.92, 0.02);
    const helm = new THREE.Mesh(new THREE.DodecahedronGeometry(0.42, 0), mats.rockDark);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.14, 0.16), mats.rockAccent);
    visor.position.set(0, 0.02, 0.35);
    head.add(helm, visor);
    if (isGk) {
      const crest = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.34, 0.56), mats.gkTrim);
      crest.position.set(0, 0.34, 0);
      head.add(crest);
    }

    bodyGroup.add(leftLeg, rightLeg, torso, leftLimb, rightLimb, head);
  } else if (faction === 'paper') {
    // PAPER: Thin, flexible, aerodynamic folded-origami silhouette
    const legGeo = new THREE.BoxGeometry(0.16, 0.85, 0.22);
    leftLeg = new THREE.Mesh(legGeo, mats.paperDark);
    leftLeg.position.set(-0.22, 0.42, 0);
    rightLeg = new THREE.Mesh(legGeo, mats.paperDark);
    rightLeg.position.set(0.22, 0.42, 0);

    // Sleek folded diamond kite torso
    const torso = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.62, 0),
      mats.paperSheet,
    );
    torso.scale.set(0.95, 1.38, 0.38);
    torso.position.y = 1.36;

    const spineTrim = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.22, 0.32), mats.paperPrimary);
    spineTrim.position.set(0, 1.34, 0.08);
    bodyGroup.add(spineTrim);

    // Flexible folded wing-planes on left & right
    leftLimb = new THREE.Group();
    leftLimb.position.set(-0.34, 1.54, -0.02);
    const lWing = new THREE.Mesh(wingGeo, isGk ? mats.gkTrim : mats.paperSheet);
    lWing.scale.x = -1;
    lWing.rotation.y = 0.25;
    const lAccent = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 0.09), mats.paperPrimary);
    lAccent.position.set(-0.36, 0.1, 0.04);
    leftLimb.add(lWing, lAccent);

    rightLimb = new THREE.Group();
    rightLimb.position.set(0.34, 1.54, -0.02);
    const rWing = new THREE.Mesh(wingGeo, isGk ? mats.gkTrim : mats.paperSheet);
    rWing.rotation.y = -0.25;
    const rAccent = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 0.09), mats.paperPrimary);
    rAccent.position.set(0.36, 0.1, 0.04);
    rightLimb.add(rWing, rAccent);

    // Sharp origami crest head
    head = new THREE.Group();
    head.position.set(0, 2.25, 0.04);
    const origamiHead = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.64, 4), mats.paperPrimary);
    origamiHead.rotation.x = Math.PI * 0.08;
    const headFold = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.36), mats.paperSheet);
    headFold.position.set(0, -0.08, 0.1);
    head.add(origamiHead, headFold);
    if (isGk) {
      const crown = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), mats.gkTrim);
      crown.position.set(0, 0.36, 0);
      head.add(crown);
    }

    bodyGroup.add(leftLeg, rightLeg, torso, leftLimb, rightLimb, head);
  } else {
    // SCISSORS: Sharp, angular, unmistakable two-pronged V-blade silhouette
    const legGeo = new THREE.CylinderGeometry(0.14, 0.2, 0.82, 5);
    leftLeg = new THREE.Mesh(legGeo, mats.scissorsDark);
    leftLeg.position.set(-0.26, 0.41, 0);
    rightLeg = new THREE.Mesh(legGeo, mats.scissorsDark);
    rightLeg.position.set(0.26, 0.41, 0);

    // Lean angular wedge torso
    const torso = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.28, 1.05, 4),
      mats.scissorsPrimary,
    );
    torso.rotation.y = Math.PI / 4;
    torso.position.y = 1.24;

    const pivotBolt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 0.45, 8),
      mats.scissorsBlade,
    );
    pivotBolt.rotation.x = Math.PI / 2;
    pivotBolt.position.set(0, 1.32, 0.18);
    bodyGroup.add(pivotBolt);

    // Two gleaming forged-steel prong blades forming V-silhouette!
    leftLimb = new THREE.Group();
    leftLimb.position.set(-0.42, 1.56, 0.05);
    const lBlade = new THREE.Mesh(bladeGeo, isGk ? mats.gkTrim : mats.scissorsBlade);
    lBlade.position.set(-0.18, 0.42, 0.24);
    lBlade.rotation.z = 0.34;
    lBlade.rotation.x = 0.35;
    const lGuard = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.34, 0.26), mats.scissorsPrimary);
    leftLimb.add(lBlade, lGuard);

    rightLimb = new THREE.Group();
    rightLimb.position.set(0.42, 1.56, 0.05);
    const rBlade = new THREE.Mesh(bladeGeo, isGk ? mats.gkTrim : mats.scissorsBlade);
    rBlade.scale.x = -1;
    rBlade.position.set(0.18, 0.42, 0.24);
    rBlade.rotation.z = -0.34;
    rBlade.rotation.x = 0.35;
    const rGuard = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.34, 0.26), mats.scissorsPrimary);
    rightLimb.add(rBlade, rGuard);

    // Sleek angular visor head
    head = new THREE.Group();
    head.position.set(0, 1.98, 0.08);
    const visorHead = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), mats.scissorsDark);
    visorHead.scale.set(0.88, 0.9, 1.25);
    const visorGlow = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.1, 0.22), mats.scissorsPrimary);
    visorGlow.position.set(0, 0.02, 0.24);
    head.add(visorHead, visorGlow);
    if (isGk) {
      const fin = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.45, 4), mats.gkTrim);
      fin.position.set(0, 0.35, 0);
      head.add(fin);
    }

    bodyGroup.add(leftLeg, rightLeg, torso, leftLimb, rightLimb, head);
  }

  // Enable shadow casting on body meshes
  if (castShadow) {
    bodyGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = false;
      }
    });
  }

  // Signature charge / ready indicator ring at athlete's feet
  const chargeRingGeo = new THREE.RingGeometry(1.15, 1.48, 24);
  chargeRingGeo.rotateX(-Math.PI / 2);
  const chargeRingMat = new THREE.MeshBasicMaterial({
    color: FACTION_META[faction].colorNum,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const chargeRing = new THREE.Mesh(chargeRingGeo, chargeRingMat);
  chargeRing.position.y = 0.09;
  chargeRing.visible = false;
  root.add(chargeRing);

  // Active Contact Arc (readable faction-specific visual cue on active frames!)
  const arcGeo =
    faction === 'rock'
      ? new THREE.CylinderGeometry(2.3, 2.3, 1.35, 10, 1, true, -Math.PI * 0.42, Math.PI * 0.84)
      : faction === 'paper'
        ? new THREE.RingGeometry(0.9, 3.85, 20, 1, -Math.PI * 0.34, Math.PI * 0.68)
        : new THREE.RingGeometry(1.0, 3.1, 18, 1, -Math.PI * 0.48, Math.PI * 0.96);

  if (faction !== 'rock') {
    arcGeo.rotateX(-Math.PI / 2);
    arcGeo.rotateY(Math.PI / 2); // Align arc center to +Z forward
  }

  const activeArcMat = new THREE.MeshBasicMaterial({
    color: FACTION_META[faction].accentNum,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const activeArc = new THREE.Mesh(arcGeo, activeArcMat);
  activeArc.position.y = faction === 'rock' ? 0.9 : 0.75;
  activeArc.visible = false;
  root.add(activeArc);

  // Recovery vulnerability ring (clear readable punish window!)
  const recGeo = new THREE.RingGeometry(1.05, 1.38, 12);
  recGeo.rotateX(-Math.PI / 2);
  const recMat = new THREE.MeshBasicMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const recoveryRing = new THREE.Mesh(recGeo, recMat);
  recoveryRing.position.y = 0.07;
  recoveryRing.visible = false;
  root.add(recoveryRing);

  return {
    root,
    bodyGroup,
    leftLimb,
    rightLimb,
    leftLeg,
    rightLeg,
    head,
    shadowMesh,
    chargeRing,
    activeArc,
    recoveryRing,
    faction,
    isGk,
  };
}

/**
 * Animates the exact moment an athlete sprints, charges, braces, slips/evades,
 * cross-cuts, wraps, recovers, or falls knocked down.
 */
export function animateAthleteRig(rig: AthleteRig, state: AthleteState, elapsedSec: number): void {
  rig.root.position.set(state.x, 0, state.z);
  const yaw = Math.atan2(state.facingX, state.facingZ);
  rig.root.rotation.y = yaw;

  const baseScale = rig.isGk ? 1.12 : 1.0;

  // Reset default pose
  rig.bodyGroup.position.set(0, 0, 0);
  rig.bodyGroup.rotation.set(0, 0, 0);
  rig.bodyGroup.scale.set(baseScale, baseScale, baseScale);
  rig.leftLimb.rotation.set(0, 0, 0);
  rig.rightLimb.rotation.set(0, 0, 0);
  rig.leftLeg.rotation.set(0, 0, 0);
  rig.rightLeg.rotation.set(0, 0, 0);

  // Charge ready ring
  if (state.chargingHoldSec > 0.02 && state.benchedTimer <= 0) {
    rig.chargeRing.visible = true;
    const mat = rig.chargeRing.material as THREE.MeshBasicMaterial;
    if (state.chargeReady) {
      const pulse = 1.0 + Math.sin(elapsedSec * 22) * 0.1;
      rig.chargeRing.scale.setScalar(pulse * 1.12);
      mat.color.setHex(0xffffff);
      mat.opacity = 0.92;
    } else {
      const pct = Math.min(1, state.chargingHoldSec / 0.22);
      rig.chargeRing.scale.setScalar(0.75 + pct * 0.35);
      mat.color.setHex(FACTION_META[rig.faction].colorNum);
      mat.opacity = 0.45 + pct * 0.35;
    }
  } else {
    rig.chargeRing.visible = false;
  }

  // Active contact arc & Recovery ring visibility
  rig.activeArc.visible = false;
  rig.recoveryRing.visible = false;

  // 1. Benched pose
  if (state.benchedTimer > 0) {
    rig.bodyGroup.position.y = -0.18;
    rig.bodyGroup.scale.set(baseScale * 0.9, baseScale * 0.85, baseScale * 0.9);
    rig.shadowMesh.scale.setScalar(0.85);
    return;
  }

  // 2. Knocked down pose (flat on turf!)
  if (state.knockdownTimer > 0) {
    rig.bodyGroup.rotation.x = -Math.PI * 0.46;
    rig.bodyGroup.position.y = 0.38;
    rig.bodyGroup.rotation.z = Math.sin(elapsedSec * 18) * 0.12;
    rig.shadowMesh.scale.setScalar(1.32);
    return;
  }

  // 3. Trade stagger pose
  if (state.staggerTimer > 0) {
    rig.bodyGroup.rotation.x = -0.36;
    rig.leftLimb.rotation.x = -0.9;
    rig.rightLimb.rotation.x = -0.9;
    return;
  }

  // 4. Paper Fold Evasive Backstep (clear visual slip while holding + moving back!)
  if (state.paperEvadeTimer > 0 && rig.faction === 'paper') {
    rig.bodyGroup.rotation.x = -0.52;
    rig.bodyGroup.scale.set(baseScale * 0.58, baseScale * 1.05, baseScale * 1.25);
    rig.leftLimb.rotation.y = 1.05;
    rig.rightLimb.rotation.y = -1.05;
    rig.bodyGroup.position.y = 0.2;
    return;
  }

  // 5. Committed Actions (Wind-up -> Active -> Recovery)
  if (state.actionType !== 'none' && state.actionPhase !== 'none') {
    const phase = state.actionPhase;
    const isSig =
      state.actionType === 'sig_rock' ||
      state.actionType === 'sig_paper' ||
      state.actionType === 'sig_scissors';

    if (phase === 'windup') {
      // Coiled readable wind-up!
      rig.bodyGroup.position.y = -0.14;
      rig.bodyGroup.rotation.x = -0.26;
      if (rig.faction === 'scissors') {
        rig.bodyGroup.rotation.y = -0.55;
        rig.leftLimb.rotation.z = 0.65;
        rig.rightLimb.rotation.z = -0.65;
      } else if (rig.faction === 'rock') {
        rig.leftLimb.rotation.y = 0.5;
        rig.rightLimb.rotation.y = -0.5;
      } else {
        rig.leftLimb.rotation.y = 0.85;
        rig.rightLimb.rotation.y = -0.85;
      }
      return;
    }

    if (phase === 'active') {
      rig.activeArc.visible = true;
      const arcMat = rig.activeArc.material as THREE.MeshBasicMaterial;
      arcMat.color.setHex(
        isSig ? FACTION_META[rig.faction].accentNum : FACTION_META[rig.faction].colorNum,
      );
      arcMat.opacity = isSig ? 0.88 : 0.6;
      rig.activeArc.scale.setScalar(isSig ? 1.12 : 0.78);

      if (state.actionType === 'sig_rock') {
        // ROCK BRACE: Deeply planted wide stance + solid fortress shield wall forward!
        rig.bodyGroup.position.y = -0.24;
        rig.bodyGroup.scale.set(baseScale * 1.18, baseScale * 0.84, baseScale * 1.12);
        rig.leftLimb.rotation.y = -0.85;
        rig.rightLimb.rotation.y = 0.85;
        rig.leftLimb.rotation.x = -0.45;
        rig.rightLimb.rotation.x = -0.45;
        rig.leftLeg.rotation.z = 0.28;
        rig.rightLeg.rotation.z = -0.28;
      } else if (state.actionType === 'sig_scissors') {
        // SCISSORS CROSS-CUT: Sharp diagonal twin-blade X-slash!
        const slashT = Math.min(1, state.actionTimer / 0.22);
        rig.bodyGroup.rotation.x = 0.48;
        rig.bodyGroup.rotation.y = -0.7 + slashT * 1.4;
        rig.leftLimb.rotation.x = -1.35;
        rig.rightLimb.rotation.x = -1.35;
        rig.leftLimb.rotation.z = -0.55 + slashT * 0.9;
        rig.rightLimb.rotation.z = 0.55 - slashT * 0.9;
        rig.activeArc.rotation.z = slashT * 1.4;
      } else if (state.actionType === 'sig_paper') {
        // PAPER FOLD & WRAP: Elongated forward whip sweep!
        rig.bodyGroup.rotation.x = 0.54;
        rig.bodyGroup.scale.set(baseScale * 1.32, baseScale * 0.94, baseScale * 1.26);
        rig.leftLimb.rotation.y = -1.15;
        rig.rightLimb.rotation.y = 1.15;
        rig.leftLimb.rotation.x = -0.9;
        rig.rightLimb.rotation.x = -0.9;
      } else if (state.actionType === 'poke') {
        rig.bodyGroup.rotation.x = 0.32;
        rig.rightLimb.rotation.x = -1.15;
        rig.activeArc.scale.setScalar(0.58);
      } else {
        // Standard Clash forward lunge
        rig.bodyGroup.rotation.x = 0.42;
        rig.leftLimb.rotation.x = -1.1;
        rig.rightLimb.rotation.x = -1.1;
      }
      return;
    }

    if (phase === 'recovery') {
      // Visibly over-extended / planted vulnerable recovery!
      rig.recoveryRing.visible = true;
      rig.recoveryRing.rotation.z = elapsedSec * 3.5;
      rig.bodyGroup.position.y = -0.1;
      rig.bodyGroup.rotation.x = state.actionType === 'sig_rock' ? 0.14 : 0.34;
      rig.bodyGroup.rotation.z = Math.sin(elapsedSec * 16) * 0.08;
      rig.leftLimb.rotation.x = 0.45;
      rig.rightLimb.rotation.x = 0.45;
      return;
    }
  }

  // 6. Standard running / idle stride
  const speed = Math.hypot(state.vx, state.vz);
  const runFactor = Math.min(1, speed / 10.5);
  const stride = Math.sin(state.stridePhase);

  rig.leftLeg.rotation.x = stride * 0.65 * runFactor;
  rig.rightLeg.rotation.x = -stride * 0.65 * runFactor;
  rig.bodyGroup.position.y = Math.abs(stride) * 0.11 * runFactor;
  rig.bodyGroup.rotation.x = 0.18 * runFactor;

  if (rig.faction === 'paper') {
    // Paper wings flex gracefully while running
    rig.leftLimb.rotation.y = 0.2 + stride * 0.35 * runFactor;
    rig.rightLimb.rotation.y = -0.2 - stride * 0.35 * runFactor;
  } else if (rig.faction === 'scissors') {
    rig.leftLimb.rotation.x = -0.15 + -stride * 0.35 * runFactor;
    rig.rightLimb.rotation.x = -0.15 + stride * 0.35 * runFactor;
  } else {
    rig.leftLimb.rotation.x = -stride * 0.35 * runFactor;
    rig.rightLimb.rotation.x = stride * 0.35 * runFactor;
  }

  // Slight crouching coil while charging signature
  if (state.chargingHoldSec > 0.02) {
    rig.bodyGroup.position.y -= 0.14;
    rig.bodyGroup.rotation.x += 0.16;
  }

  rig.shadowMesh.scale.setScalar((rig.isGk ? 1.18 : 1.0) * (1 - runFactor * 0.08));
}
