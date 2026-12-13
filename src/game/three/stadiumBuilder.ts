import * as THREE from 'three';
import {
  HEX_EDGES,
  HEX_VERTICES,
  getBenchSlotPosition,
  getGoalEdge,
} from '../hexPitch';
import { FACTIONS, FACTION_META, TUNING, type FactionId } from '../tuning';

export interface StadiumHandles {
  group: THREE.Group;
  wallBumperMats: Map<number, THREE.MeshStandardMaterial>;
  aimedGoalHighlights: Record<FactionId, THREE.Group>;
  tesseractCrown: THREE.Group;
}

/**
 * Generates a sharp procedural hexagonal pitch texture with mowed chevron bands,
 * crisp chalk lines, center 3-way kickoff triad, and faction goal creases.
 */
function createPitchTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  const cy = size / 2;
  const scale = (size * 0.475) / TUNING.HEX_RADIUS;

  // Base deep architectural stadium turf
  ctx.fillStyle = '#183d30';
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric hexagonal mowing stripes
  for (let ring = 12; ring >= 1; ring--) {
    const r = (ring / 12) * TUNING.HEX_RADIUS * scale;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = ((-120 + i * 60) * Math.PI) / 180;
      const vx = cx + Math.cos(a) * r;
      const vy = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.fillStyle = ring % 2 === 0 ? '#1d4939' : '#173d2f';
    ctx.fill();
  }

  // Subtle 3-sector dividing lines from center to non-goal wall midpoints
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 3;
  for (const edge of HEX_EDGES) {
    if (edge.goalFaction !== null) continue;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + edge.midX * scale, cy + edge.midZ * scale);
    ctx.stroke();
  }

  // Outer pitch perimeter line
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const v = HEX_VERTICES[i];
    const px = cx + v.x * scale;
    const py = cy + v.z * scale;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.72)';
  ctx.lineWidth = 5;
  ctx.stroke();

  // Center midfield circle + inner hex kickoff emblem
  ctx.beginPath();
  ctx.arc(cx, cy, 7.2 * scale, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.75)';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = ((-120 + i * 60) * Math.PI) / 180;
    const vx = cx + Math.cos(a) * 2.2 * scale;
    const vy = cy + Math.sin(a) * 2.2 * scale;
    if (i === 0) ctx.moveTo(vx, vy);
    else ctx.lineTo(vx, vy);
  }
  ctx.closePath();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Center kickoff spot
  ctx.beginPath();
  ctx.arc(cx, cy, 0.65 * scale, 0, Math.PI * 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();

  // Three faction goal creases & colored goal-line markers
  for (const f of FACTIONS) {
    const edge = getGoalEdge(f);
    const meta = FACTION_META[f];
    const gx = cx + edge.midX * scale;
    const gy = cy + edge.midZ * scale;

    // Semicircular crease facing inward
    const inAngle = Math.atan2(-edge.outNormalZ, -edge.outNormalX);
    ctx.beginPath();
    ctx.arc(gx, gy, TUNING.GOAL_CREASE_RADIUS * scale, inAngle - Math.PI / 2, inAngle + Math.PI / 2);
    ctx.fillStyle = `${meta.colorHex}18`;
    ctx.fill();
    ctx.strokeStyle = `${meta.colorHex}cc`;
    ctx.lineWidth = 4;
    ctx.stroke();

    // Crisp colored goal line
    const p1x = cx + (edge.midX - edge.tangentX * TUNING.GOAL_HALF_WIDTH) * scale;
    const p1y = cy + (edge.midZ - edge.tangentZ * TUNING.GOAL_HALF_WIDTH) * scale;
    const p2x = cx + (edge.midX + edge.tangentX * TUNING.GOAL_HALF_WIDTH) * scale;
    const p2y = cy + (edge.midZ + edge.tangentZ * TUNING.GOAL_HALF_WIDTH) * scale;
    ctx.beginPath();
    ctx.moveTo(p1x, p1y);
    ctx.lineTo(p2x, p2y);
    ctx.strokeStyle = meta.colorHex;
    ctx.lineWidth = 8;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function buildTesseractStadium(
  maxAnisotropy: number,
  receiveShadows: boolean,
): StadiumHandles {
  const group = new THREE.Group();
  const wallBumperMats = new Map<number, THREE.MeshStandardMaterial>();
  const aimedGoalHighlights = {} as Record<FactionId, THREE.Group>;

  // 1. Flat Hexagonal Pitch Mesh
  const pitchShape = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const v = HEX_VERTICES[i];
    // Shape is in XY; after rotateX(Math.PI/2), shape Y maps to +Z
    if (i === 0) pitchShape.moveTo(v.x, v.z);
    else pitchShape.lineTo(v.x, v.z);
  }
  pitchShape.closePath();

  const pitchGeo = new THREE.ShapeGeometry(pitchShape);
  // Normalize UVs so our 1024x1024 canvas maps accurately onto the hexagon
  const posAttr = pitchGeo.attributes.position;
  const uvArr = new Float32Array(posAttr.count * 2);
  const uvScale = 0.475 / TUNING.HEX_RADIUS;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getY(i);
    uvArr[i * 2] = 0.5 + x * uvScale;
    uvArr[i * 2 + 1] = 0.5 - z * uvScale;
  }
  pitchGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  pitchGeo.rotateX(Math.PI / 2);

  const pitchMat = new THREE.MeshStandardMaterial({
    map: createPitchTexture(maxAnisotropy),
    roughness: 0.88,
    metalness: 0.04,
  });
  const pitchMesh = new THREE.Mesh(pitchGeo, pitchMat);
  pitchMesh.receiveShadow = receiveShadows;
  pitchMesh.position.y = 0;
  group.add(pitchMesh);

  // Outer dark apron floor beneath and around the pitch (extends cleanly into stadium bowl)
  const apronGeo = new THREE.CylinderGeometry(82, 86, 1.2, 6);
  apronGeo.rotateY(Math.PI / 6);
  const apronMat = new THREE.MeshStandardMaterial({
    color: 0x0e1520,
    roughness: 0.85,
    metalness: 0.2,
    flatShading: true,
  });
  const apronMesh = new THREE.Mesh(apronGeo, apronMat);
  apronMesh.position.y = -0.65;
  group.add(apronMesh);

  // 2. Low Rebound Walls & Three Alternating Goals
  const wallBaseMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.52,
    metalness: 0.45,
    flatShading: true,
  });

  for (const edge of HEX_EDGES) {
    const edgeLen = Math.hypot(edge.bx - edge.ax, edge.bz - edge.az);
    const edgeAngle = Math.atan2(edge.tangentX, edge.tangentZ);

    const bumperMat = new THREE.MeshStandardMaterial({
      color: edge.goalFaction ? FACTION_META[edge.goalFaction].colorNum : 0x64748b,
      emissive: edge.goalFaction ? FACTION_META[edge.goalFaction].colorNum : 0x334155,
      emissiveIntensity: edge.goalFaction ? 0.45 : 0.2,
      roughness: 0.3,
      metalness: 0.5,
    });
    wallBumperMats.set(edge.index, bumperMat);

    if (edge.goalFaction === null) {
      // Full low rebound wall along this side
      const wallGroup = new THREE.Group();
      wallGroup.position.set(
        edge.midX + edge.outNormalX * 0.55,
        0,
        edge.midZ + edge.outNormalZ * 0.55,
      );
      wallGroup.rotation.y = edgeAngle;

      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, TUNING.WALL_HEIGHT, edgeLen + 0.6),
        wallBaseMat,
      );
      body.position.y = TUNING.WALL_HEIGHT * 0.5;
      body.receiveShadow = receiveShadows;
      wallGroup.add(body);

      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(1.22, 0.24, edgeLen - 0.8),
        bumperMat,
      );
      strip.position.y = TUNING.WALL_HEIGHT * 0.66;
      wallGroup.add(strip);

      group.add(wallGroup);
    } else {
      // Goal side: two corner rebound wings + central low-poly goal structure!
      const faction = edge.goalFaction;
      const meta = FACTION_META[faction];
      const wingLen = (edgeLen - TUNING.GOAL_HALF_WIDTH * 2) * 0.5;

      for (const side of [-1, 1]) {
        const offsetAlong = side * (TUNING.GOAL_HALF_WIDTH + wingLen * 0.5);
        const wingGroup = new THREE.Group();
        wingGroup.position.set(
          edge.midX + edge.tangentX * offsetAlong + edge.outNormalX * 0.55,
          0,
          edge.midZ + edge.tangentZ * offsetAlong + edge.outNormalZ * 0.55,
        );
        wingGroup.rotation.y = edgeAngle;

        const body = new THREE.Mesh(
          new THREE.BoxGeometry(1.1, TUNING.WALL_HEIGHT, wingLen + 0.4),
          wallBaseMat,
        );
        body.position.y = TUNING.WALL_HEIGHT * 0.5;
        wingGroup.add(body);

        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(1.22, 0.24, Math.max(1, wingLen - 0.5)),
          bumperMat,
        );
        strip.position.y = TUNING.WALL_HEIGHT * 0.66;
        wingGroup.add(strip);

        group.add(wingGroup);
      }

      // Goal Frame (posts, crossbar, back supports, translucent polygonal net)
      const goalGroup = new THREE.Group();
      goalGroup.position.set(edge.midX, 0, edge.midZ);
      // Orient local +Z outward along edge.outNormal, local +X along edge.tangent
      const goalYaw = Math.atan2(edge.outNormalX, edge.outNormalZ);
      goalGroup.rotation.y = goalYaw;

      const postMat = new THREE.MeshStandardMaterial({
        color: meta.colorNum,
        roughness: 0.28,
        metalness: 0.65,
        emissive: meta.colorNum,
        emissiveIntensity: 0.35,
        flatShading: true,
      });

      const gw = TUNING.GOAL_HALF_WIDTH;
      const gh = TUNING.GOAL_HEIGHT;
      const gd = TUNING.GOAL_DEPTH;

      const postGeo = new THREE.CylinderGeometry(0.28, 0.34, gh, 6);
      const lPost = new THREE.Mesh(postGeo, postMat);
      lPost.position.set(-gw, gh / 2, 0);
      const rPost = new THREE.Mesh(postGeo, postMat);
      rPost.position.set(gw, gh / 2, 0);

      const crossbar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.26, 0.26, gw * 2 + 0.5, 6),
        postMat,
      );
      crossbar.rotation.z = Math.PI / 2;
      crossbar.position.set(0, gh, 0);

      const backBar = new THREE.Mesh(
        new THREE.BoxGeometry(gw * 2, 0.25, 0.25),
        wallBaseMat,
      );
      backBar.position.set(0, 0.14, gd);

      const topBackBar = new THREE.Mesh(
        new THREE.BoxGeometry(gw * 1.9, 0.22, 0.22),
        wallBaseMat,
      );
      topBackBar.position.set(0, gh * 0.86, gd * 0.88);

      // Angled back stanchions
      const stanchionGeo = new THREE.CylinderGeometry(0.14, 0.16, Math.hypot(gd, gh * 0.2), 5);
      for (const side of [-1, 1]) {
        const s = new THREE.Mesh(stanchionGeo, wallBaseMat);
        s.position.set(side * gw * 0.96, gh * 0.5, gd * 0.92);
        s.rotation.x = 0.12;
        goalGroup.add(s);
      }

      // Crisp wireframe + tinted translucent net
      const netMat = new THREE.MeshBasicMaterial({
        color: meta.accentNum,
        wireframe: true,
        transparent: true,
        opacity: 0.35,
      });
      const backNet = new THREE.Mesh(new THREE.PlaneGeometry(gw * 2, gh * 0.9, 10, 4), netMat);
      backNet.position.set(0, gh * 0.45, gd * 0.94);

      const topNet = new THREE.Mesh(new THREE.PlaneGeometry(gw * 2, gd, 10, 4), netMat);
      topNet.rotation.x = Math.PI / 2;
      topNet.position.set(0, gh * 0.93, gd * 0.48);

      const sideNetGeo = new THREE.PlaneGeometry(gd, gh * 0.92, 4, 4);
      const lNet = new THREE.Mesh(sideNetGeo, netMat);
      lNet.rotation.y = Math.PI / 2;
      lNet.position.set(-gw, gh * 0.46, gd * 0.48);
      const rNet = new THREE.Mesh(sideNetGeo, netMat);
      rNet.rotation.y = Math.PI / 2;
      rNet.position.set(gw, gh * 0.46, gd * 0.48);

      // Subtle glowing goal floor deck inside net
      const goalFloor = new THREE.Mesh(
        new THREE.PlaneGeometry(gw * 2, gd),
        new THREE.MeshBasicMaterial({
          color: meta.colorNum,
          transparent: true,
          opacity: 0.16,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      goalFloor.rotation.x = -Math.PI / 2;
      goalFloor.position.set(0, 0.04, gd * 0.5);

      goalGroup.add(lPost, rPost, crossbar, backBar, topBackBar, backNet, topNet, lNet, rNet, goalFloor);

      // Dynamic Aimed Goal Highlight (shown when human carrier aims at this rival goal!)
      const aimHighlight = new THREE.Group();
      const targetBar = new THREE.Mesh(
        new THREE.BoxGeometry(gw * 1.92, 0.32, 0.5),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.9,
        }),
      );
      targetBar.position.set(0, gh + 0.55, 0);

      const chevronShape = new THREE.Shape();
      chevronShape.moveTo(0, -1.2);
      chevronShape.lineTo(1.3, 0.4);
      chevronShape.lineTo(0.7, 0.4);
      chevronShape.lineTo(0, -0.45);
      chevronShape.lineTo(-0.7, 0.4);
      chevronShape.lineTo(-1.3, 0.4);
      chevronShape.closePath();
      const chevronGeo = new THREE.ShapeGeometry(chevronShape);
      const chevronMesh = new THREE.Mesh(
        chevronGeo,
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          side: THREE.DoubleSide,
        }),
      );
      chevronMesh.position.set(0, gh + 2.3, 0);
      aimHighlight.add(targetBar, chevronMesh);
      aimHighlight.visible = false;

      goalGroup.add(aimHighlight);
      aimedGoalHighlights[faction] = aimHighlight;

      group.add(goalGroup);

      // Sideline Bench Pads for this faction (2 slots outside wall)
      const benchMat = new THREE.MeshStandardMaterial({
        color: meta.darkNum,
        roughness: 0.65,
        metalness: 0.3,
      });
      for (let slot = 0; slot < 2; slot++) {
        const bp = getBenchSlotPosition(faction, slot);
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.7, 0.25, 6), benchMat);
        pad.position.set(bp.x, 0.12, bp.z);
        const rim = new THREE.Mesh(
          new THREE.RingGeometry(1.42, 1.68, 6),
          new THREE.MeshBasicMaterial({
            color: meta.colorNum,
            side: THREE.DoubleSide,
          }),
        );
        rim.rotation.x = -Math.PI / 2;
        rim.position.set(bp.x, 0.26, bp.z);
        group.add(pad, rim);
      }
    }
  }

  // 3. Tiered Hexagonal Stadium Bowl & Instanced Low-Poly Crowd
  const tierColors = [0x151e2c, 0x1a2536, 0x202d40];
  for (let t = 0; t < 3; t++) {
    const innerR = TUNING.HEX_RADIUS + 8.5 + t * 5.2;
    const outerR = innerR + 4.8;
    const height = 2.6 + t * 3.1;

    const ringShape = new THREE.Shape();
    for (let i = 0; i < 6; i++) {
      const a = ((-120 + i * 60) * Math.PI) / 180;
      const x = Math.cos(a) * outerR;
      const y = Math.sin(a) * outerR;
      if (i === 0) ringShape.moveTo(x, y);
      else ringShape.lineTo(x, y);
    }
    ringShape.closePath();

    const hole = new THREE.Path();
    for (let i = 0; i < 6; i++) {
      const a = ((-120 + i * 60) * Math.PI) / 180;
      const x = Math.cos(a) * innerR;
      const y = Math.sin(a) * innerR;
      if (i === 0) hole.moveTo(x, y);
      else hole.lineTo(x, y);
    }
    hole.closePath();
    ringShape.holes.push(hole);

    const tierGeo = new THREE.ExtrudeGeometry(ringShape, {
      depth: height,
      bevelEnabled: false,
    });
    tierGeo.rotateX(Math.PI / 2);

    const tierMesh = new THREE.Mesh(
      tierGeo,
      new THREE.MeshStandardMaterial({
        color: tierColors[t],
        roughness: 0.78,
        metalness: 0.22,
        flatShading: true,
      }),
    );
    tierMesh.position.y = height - 0.5;
    group.add(tierMesh);
  }

  // Instanced low-poly spectators across stadium tiers (tinted subtly by faction zones)
  const crowdGeo = new THREE.BoxGeometry(0.85, 1.3, 0.85);
  const crowdMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.7,
    metalness: 0.1,
    flatShading: true,
  });
  const totalCrowd = 240;
  const crowdInst = new THREE.InstancedMesh(crowdGeo, crowdMat, totalCrowd);
  crowdInst.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let idx = 0;
  for (let side = 0; side < 6; side++) {
    const a = HEX_VERTICES[side];
    const b = HEX_VERTICES[(side + 1) % 6];
    const edge = HEX_EDGES[side];
    // Pick faction tint closest to this stadium stand
    const standFaction: FactionId =
      edge.goalFaction ?? (side === 1 ? 'paper' : side === 5 ? 'rock' : 'scissors');
    const baseCol = new THREE.Color(FACTION_META[standFaction].colorNum);
    const neutralCol = new THREE.Color(0x475569);

    for (let tier = 0; tier < 3; tier++) {
      const countOnRow = tier === 0 ? 11 : tier === 1 ? 14 : 15;
      for (let k = 0; k < countOnRow && idx < totalCrowd; k++) {
        const u = (k + 0.5) / countOnRow;
        const bx = a.x + (b.x - a.x) * u;
        const bz = a.z + (b.z - a.z) * u;
        const distOut = 9.5 + tier * 5.2;
        const px = bx + edge.outNormalX * distOut;
        const pz = bz + edge.outNormalZ * distOut;
        const py = 2.8 + tier * 3.1;

        dummy.position.set(px, py, pz);
        dummy.rotation.set(0, Math.atan2(-edge.outNormalX, -edge.outNormalZ), 0);
        const s = 0.85 + ((idx * 17) % 10) * 0.035;
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        crowdInst.setMatrixAt(idx, dummy.matrix);

        const mix = (idx * 37) % 10 < 5 ? 0.55 : 0.15;
        color.copy(neutralCol).lerp(baseCol, mix);
        crowdInst.setColorAt(idx, color);
        idx++;
      }
    }
  }
  crowdInst.instanceMatrix.needsUpdate = true;
  if (crowdInst.instanceColor) crowdInst.instanceColor.needsUpdate = true;
  crowdInst.computeBoundingSphere();
  group.add(crowdInst);

  // 4. Six Iconic Tesseract Corner Pylons & Floating Overhead Architectural Frame
  const pylonMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.4,
    metalness: 0.65,
    flatShading: true,
  });
  const lightBarMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0xe2e8f0,
    emissiveIntensity: 1.2,
    roughness: 0.2,
  });

  for (let i = 0; i < 6; i++) {
    const v = HEX_VERTICES[i];
    const len = Math.hypot(v.x, v.z);
    const nx = v.x / len;
    const nz = v.z / len;

    const pylon = new THREE.Group();
    pylon.position.set(nx * (TUNING.HEX_RADIUS + 20.5), 0, nz * (TUNING.HEX_RADIUS + 20.5));
    pylon.rotation.y = Math.atan2(-nx, -nz);

    const mast = new THREE.Mesh(new THREE.BoxGeometry(2.2, 24, 2.6), pylonMat);
    mast.position.y = 12;
    mast.rotation.x = 0.16;

    const head = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.4, 2.2), pylonMat);
    head.position.set(0, 23.6, 2.8);

    const lamp = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.45, 0.8), lightBarMat);
    lamp.position.set(0, 22.8, 3.2);

    pylon.add(mast, head, lamp);
    group.add(pylon);
  }

  // Architectural Tesseract Crown Frame high around perimeter (outside camera cone, pure spectacle)
  const tesseractCrown = new THREE.Group();
  const crownMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.35,
    metalness: 0.78,
    flatShading: true,
  });
  const crownRing = new THREE.Mesh(
    new THREE.TorusGeometry(TUNING.HEX_RADIUS + 23, 0.45, 6, 6),
    crownMat,
  );
  crownRing.rotation.x = Math.PI / 2;
  crownRing.position.y = 26;
  tesseractCrown.add(crownRing);

  const innerRing = new THREE.Mesh(
    new THREE.TorusGeometry(TUNING.HEX_RADIUS + 25.5, 0.22, 4, 6),
    new THREE.MeshBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.55,
    }),
  );
  innerRing.rotation.x = Math.PI / 2;
  innerRing.rotation.z = Math.PI / 6;
  innerRing.position.y = 28;
  tesseractCrown.add(innerRing);

  group.add(tesseractCrown);

  return {
    group,
    wallBumperMats,
    aimedGoalHighlights,
    tesseractCrown,
  };
}
