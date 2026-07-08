import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { feature } from 'topojson-client';
import landTopology from 'world-atlas/land-50m.json';
import countriesTopology from 'world-atlas/countries-50m.json';

// ─── Station Data ───────────────────────────────────────────────
const STATIONS = [
  { code: 'KERG', name: 'Kerguelen',     lat: -49.35, lon: 70.25,  baseline: 3900 },
  { code: 'KIEL', name: 'Kiel',          lat: 54.34,  lon: 10.12,  baseline: 5200 },
  { code: 'JUNG', name: 'Jungfraujoch',  lat: 46.55,  lon: 7.98,   baseline: 12000 },
  { code: 'OULU', name: 'Oulu',          lat: 65.05,  lon: 25.47,  baseline: 6500 },
  { code: 'THUL', name: 'Thule',         lat: 76.50,  lon: -68.70, baseline: 4800 },
  { code: 'MCMU', name: 'McMurdo',       lat: -77.85, lon: 166.67, baseline: 3200 },
  { code: 'APTY', name: 'Apatity',       lat: 67.57,  lon: 33.40,  baseline: 6100 },
  { code: 'ROME', name: 'Rome',          lat: 41.86,  lon: 12.47,  baseline: 3800 },
  { code: 'NWRK', name: 'Newark',        lat: 39.68,  lon: -75.75, baseline: 3700 },
  { code: 'CALG', name: 'Calgary',       lat: 51.08,  lon: -114.13,baseline: 4500 },
  { code: 'MXCO', name: 'Mexico City',   lat: 19.33,  lon: -99.18, baseline: 2600 },
  { code: 'DRBS', name: 'Dourbes',       lat: 50.10,  lon: 4.60,   baseline: 3900 },
];

const EARTH_RADIUS = 3.75;
const PARTICLE_HEIGHT = 4.0;
const MAX_PARTICLES_PER_STATION = 80;
const MAX_SPARKS = 200;
const SPARK_LIFE = 0.4;
const GLE_THRESHOLD = 1.10; // 10% above baseline

// ─── State ──────────────────────────────────────────────────────
let scene, camera, renderer, controls, composer, bloomPass;
let clock = new THREE.Clock();
let earthGroup, stationMeshes = [], stationLabels = [];
let particles = [], sparks = [];
let gleActive = false, gleIntensity = 0;
let noiseCtx, noiseCanvas;
let stationData = new Map(); // code -> { current, baseline, history[], gle }
let raycaster = new THREE.Raycaster();
let mouse = new THREE.Vector2(-999, -999);
let hoveredStation = null;
let screenShake = { x: 0, y: 0 };
let cameraBasePos = new THREE.Vector3();

// Initialize station data
STATIONS.forEach(s => {
  stationData.set(s.code, {
    current: s.baseline,
    baseline: s.baseline,
    history: [],
    gle: false,
    gleFlicker: 0,
  });
});

// ─── Utilities ──────────────────────────────────────────────────
function latLonToVec3(lat, lon, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

function randomSpherical(radius) {
  const u = Math.random();
  const v = Math.random();
  const theta = 2 * Math.PI * u;
  const phi = Math.acos(2 * v - 1);
  return new THREE.Vector3(
    radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.sin(phi) * Math.sin(theta),
    radius * Math.cos(phi)
  );
}

// ─── Scene Setup ────────────────────────────────────────────────
function initScene() {
  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x000011, 0.015);

  camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
  camera.position.set(0, 4.5, 12);
  cameraBasePos.copy(camera.position);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  document.body.prepend(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  controls.minDistance = 6;
  controls.maxDistance = 25;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.3;

  // Post-processing
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    1.0, 0.35, 0.82
  );
  composer.addPass(bloomPass);

  // Noise canvas
  noiseCanvas = document.getElementById('noise-canvas');
  noiseCanvas.width = 256;
  noiseCanvas.height = 256;
  noiseCtx = noiseCanvas.getContext('2d');

  // Ambient light
  scene.add(new THREE.AmbientLight(0x112244, 0.5));

  // Sun light
  const sunLight = new THREE.DirectionalLight(0xffffff, 1.0);
  sunLight.position.set(10, 5, 10);
  scene.add(sunLight);

  // Subtle blue fill
  const fillLight = new THREE.DirectionalLight(0x4488ff, 0.3);
  fillLight.position.set(-5, -3, -5);
  scene.add(fillLight);

  window.addEventListener('resize', onResize);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('touchstart', onTouch, { passive: true });
  window.addEventListener('touchmove', onTouch, { passive: true });
}

// ─── Earth Texture Generation ───────────────────────────────────
function generateEarthTexture() {
  const W = 2048;
  const H = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Ocean base — deep dark navy
  ctx.fillStyle = '#050510';
  ctx.fillRect(0, 0, W, H);

  // Subtle ocean gradient (deeper at poles)
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, H);
  oceanGrad.addColorStop(0, 'rgba(5,8,30,1)');
  oceanGrad.addColorStop(0.3, 'rgba(6,6,20,1)');
  oceanGrad.addColorStop(0.5, 'rgba(8,8,22,1)');
  oceanGrad.addColorStop(0.7, 'rgba(6,6,20,1)');
  oceanGrad.addColorStop(1, 'rgba(5,8,30,1)');
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, W, H);

  // Get land polygons from TopoJSON
  const land = feature(landTopology, landTopology.objects.land);
  const countries = feature(countriesTopology, countriesTopology.objects.countries);

  // Helper: lon/lat to pixel
  const toX = (lon) => ((lon + 180) / 360) * W;
  const toY = (lat) => ((90 - lat) / 180) * H;

  // Draw filled land masses — dark muted land color
  ctx.fillStyle = 'rgba(14, 18, 40, 1)';
  drawGeoJSON(ctx, land, toX, toY, true);

  // Draw country borders — very subtle
  ctx.strokeStyle = 'rgba(20, 40, 80, 0.3)';
  ctx.lineWidth = 0.5;
  drawGeoJSON(ctx, countries, toX, toY, false);

  // Draw coastlines — glowing cyan outline
  ctx.strokeStyle = 'rgba(40, 120, 180, 0.5)';
  ctx.lineWidth = 1.2;
  ctx.shadowColor = 'rgba(60, 160, 220, 0.4)';
  ctx.shadowBlur = 3;
  drawGeoJSON(ctx, land, toX, toY, false);
  ctx.shadowBlur = 0;

  // Second pass: brighter thin coastline on top
  ctx.strokeStyle = 'rgba(70, 180, 230, 0.35)';
  ctx.lineWidth = 0.6;
  drawGeoJSON(ctx, land, toX, toY, false);

  // Grid lines — very subtle latitude/longitude
  ctx.strokeStyle = 'rgba(20, 50, 90, 0.12)';
  ctx.lineWidth = 0.5;
  for (let lat = -75; lat <= 75; lat += 15) {
    ctx.beginPath();
    ctx.moveTo(0, toY(lat));
    ctx.lineTo(W, toY(lat));
    ctx.stroke();
  }
  for (let lon = -180; lon < 180; lon += 15) {
    ctx.beginPath();
    ctx.moveTo(toX(lon), 0);
    ctx.lineTo(toX(lon), H);
    ctx.stroke();
  }
  // Equator slightly brighter
  ctx.strokeStyle = 'rgba(30, 70, 120, 0.2)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(0, toY(0));
  ctx.lineTo(W, toY(0));
  ctx.stroke();

  return new THREE.CanvasTexture(canvas);
}

function drawGeoJSON(ctx, geojson, toX, toY, fill) {
  const drawRing = (coords) => {
    ctx.beginPath();
    for (let i = 0; i < coords.length; i++) {
      const x = toX(coords[i][0]);
      const y = toY(coords[i][1]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (fill) {
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.closePath();
      ctx.stroke();
    }
  };

  const drawPolygon = (polygon) => {
    // Check for antimeridian-crossing polygons by looking for large lon jumps
    for (const ring of polygon) {
      // Split rings that cross the antimeridian
      const segments = splitAtAntimeridian(ring);
      for (const seg of segments) {
        drawRing(seg);
      }
    }
  };

  const geoms = geojson.type === 'FeatureCollection'
    ? geojson.features.map(f => f.geometry)
    : [geojson.geometry || geojson];

  for (const geom of geoms) {
    if (!geom) continue;
    if (geom.type === 'Polygon') {
      drawPolygon(geom.coordinates);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        drawPolygon(poly);
      }
    }
  }
}

function splitAtAntimeridian(ring) {
  // If no big lon jump, return as-is
  let hasJump = false;
  for (let i = 1; i < ring.length; i++) {
    if (Math.abs(ring[i][0] - ring[i - 1][0]) > 180) {
      hasJump = true;
      break;
    }
  }
  if (!hasJump) return [ring];

  // Split into segments at antimeridian crossings
  const segments = [];
  let current = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    const dx = ring[i][0] - ring[i - 1][0];
    if (Math.abs(dx) > 180) {
      segments.push(current);
      current = [];
    }
    current.push(ring[i]);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

// ─── Earth Globe ────────────────────────────────────────────────
function createEarth() {
  earthGroup = new THREE.Group();

  // Generate earth texture with continents
  const earthTexture = generateEarthTexture();

  // Main sphere with texture
  const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 96, 96);
  const earthMat = new THREE.MeshPhongMaterial({
    map: earthTexture,
    emissive: 0x020208,
    emissiveMap: earthTexture,
    emissiveIntensity: 0.5,
    specular: 0x111133,
    shininess: 8,
  });
  const earthMesh = new THREE.Mesh(earthGeo, earthMat);
  earthGroup.add(earthMesh);

  // 3D coastline outlines on the sphere surface for extra glow
  const land = feature(landTopology, landTopology.objects.land);
  addCoastlineLines(land);

  // Atmosphere glow — outer rim
  const atmosGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.025, 64, 64);
  const atmosMat = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vNormal;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vNormal;
      void main() {
        float intensity = pow(0.62 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.5);
        gl_FragColor = vec4(0.15, 0.40, 0.72, 1.0) * intensity * 0.7;
      }
    `,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  });
  earthGroup.add(new THREE.Mesh(atmosGeo, atmosMat));

  // Inner atmosphere — subtle surface glow
  const innerAtmosGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.005, 64, 64);
  const innerAtmosMat = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vNormal;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vNormal;
      void main() {
        float rim = 1.0 - dot(vNormal, vec3(0.0, 0.0, 1.0));
        float intensity = smoothstep(0.4, 1.0, rim) * 0.15;
        gl_FragColor = vec4(0.2, 0.5, 1.0, intensity);
      }
    `,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: false,
  });
  earthGroup.add(new THREE.Mesh(innerAtmosGeo, innerAtmosMat));

  scene.add(earthGroup);
}

function addCoastlineLines(land) {
  const geoms = land.geometry ? [land.geometry] : [land];

  const processCoords = (coords) => {
    const segments = splitAtAntimeridian(coords);
    for (const seg of segments) {
      if (seg.length < 3) continue;
      const points = [];
      for (let i = 0; i < seg.length; i++) {
        points.push(latLonToVec3(seg[i][1], seg[i][0], EARTH_RADIUS + 0.012));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(points);
      const mat = new THREE.LineBasicMaterial({
        color: 0x2888bb,
        transparent: true,
        opacity: 0.18,
      });
      earthGroup.add(new THREE.Line(geo, mat));
    }
  };

  for (const geom of geoms) {
    if (geom.type === 'Polygon') {
      for (const ring of geom.coordinates) processCoords(ring);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        for (const ring of poly) processCoords(ring);
      }
    }
  }
}

// ─── Stars ──────────────────────────────────────────────────────
function createStars() {
  const count = 3000;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const p = randomSpherical(50 + Math.random() * 100);
    positions[i * 3] = p.x;
    positions[i * 3 + 1] = p.y;
    positions[i * 3 + 2] = p.z;

    const brightness = 0.3 + Math.random() * 0.7;
    colors[i * 3] = brightness * (0.8 + Math.random() * 0.2);
    colors[i * 3 + 1] = brightness * (0.85 + Math.random() * 0.15);
    colors[i * 3 + 2] = brightness;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 0.15,
    vertexColors: true,
    transparent: true,
    opacity: 0.8,
    sizeAttenuation: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  scene.add(new THREE.Points(geo, mat));
}

// ─── Station Markers ────────────────────────────────────────────
// Per-station pulse state (triggered on particle impact)
const stationPulse = new Map();
STATIONS.forEach(s => stationPulse.set(s.code, { intensity: 0 }));

function createStationMarkers() {
  // Small subtle glow sprite
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = 32;
  glowCanvas.height = 32;
  const ctx = glowCanvas.getContext('2d');
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(100,220,255,0.9)');
  gradient.addColorStop(0.3, 'rgba(80,180,255,0.3)');
  gradient.addColorStop(0.6, 'rgba(40,100,200,0.08)');
  gradient.addColorStop(1, 'rgba(0,30,100,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 32, 32);
  const glowTexture = new THREE.CanvasTexture(glowCanvas);

  STATIONS.forEach(station => {
    const pos = latLonToVec3(station.lat, station.lon, EARTH_RADIUS + 0.015);

    // Tiny core dot
    const dotGeo = new THREE.SphereGeometry(0.018, 6, 6);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x3f9fd6 });
    const dot = new THREE.Mesh(dotGeo, dotMat);
    dot.position.copy(pos);
    dot.userData = { stationCode: station.code, baseScale: 1.0 };
    earthGroup.add(dot);
    stationMeshes.push(dot);

    // Small glow sprite
    const spriteMat = new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0x3f9fd6,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.copy(pos);
    sprite.scale.set(0.18, 0.18, 0.18);
    sprite.userData = { stationCode: station.code, isGlow: true, baseScale: 0.18 };
    earthGroup.add(sprite);
    stationLabels.push(sprite);
  });
}

function updateStationPulses(dt) {
  stationPulse.forEach((pulse) => {
    pulse.intensity = Math.max(0, pulse.intensity - dt * 3.0);
  });

  // Apply pulse to markers
  stationMeshes.forEach(mesh => {
    const code = mesh.userData.stationCode;
    const pulse = stationPulse.get(code);
    const p = pulse ? pulse.intensity : 0;
    const scale = 1.0 + p * 2.5;
    mesh.scale.setScalar(scale);
  });

  stationLabels.forEach(sprite => {
    const code = sprite.userData.stationCode;
    const pulse = stationPulse.get(code);
    const p = pulse ? pulse.intensity : 0;
    const base = sprite.userData.baseScale;
    const scale = base + p * 0.35;
    sprite.scale.setScalar(scale);
    sprite.material.opacity = 0.3 + p * 0.6;
  });
}

// ─── Particle System (Cosmic Rays) ─────────────────────────────
function createParticleTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.08, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.2, 'rgba(200,235,255,0.7)');
  g.addColorStop(0.45, 'rgba(100,180,255,0.25)');
  g.addColorStop(0.7, 'rgba(60,120,255,0.08)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

const particleTexture = createParticleTexture();

class CosmicRayParticle {
  constructor(station) {
    this.station = station;
    this.reset();
  }

  reset() {
    const s = this.station;
    const surfacePos = latLonToVec3(s.lat, s.lon, EARTH_RADIUS);
    const normal = surfacePos.clone().normalize();

    // Start position: above the station with some random offset
    const height = EARTH_RADIUS + PARTICLE_HEIGHT + Math.random() * 1.5;
    const offset = new THREE.Vector3(
      (Math.random() - 0.5) * 0.8,
      (Math.random() - 0.5) * 0.8,
      (Math.random() - 0.5) * 0.8
    );
    this.position = normal.clone().multiplyScalar(height).add(offset);
    this.target = surfacePos.clone();
    this.direction = this.target.clone().sub(this.position).normalize();
    this.speed = 2.0 + Math.random() * 2.5;
    this.life = 1.0;
    this.alive = true;
    this.size = 0.15 + Math.random() * 0.18;
    this.trail = [];

    // Color based on GLE state
    const data = stationData.get(s.code);
    if (data && data.gle) {
      // GLE: red/orange/magenta
      const hue = Math.random() * 0.1; // 0-0.1 range = red to orange
      this.color = new THREE.Color().setHSL(hue, 1, 0.6);
    } else {
      // Normal: bright white to light blue
      const hue = 0.55 + Math.random() * 0.1;
      const sat = 0.05 + Math.random() * 0.2;
      this.color = new THREE.Color().setHSL(hue, sat, 0.92 + Math.random() * 0.08);
    }
  }

  update(dt) {
    if (!this.alive) return;

    this.trail.push(this.position.clone());
    if (this.trail.length > 8) this.trail.shift();

    this.position.add(this.direction.clone().multiplyScalar(this.speed * dt));

    // Check if reached surface
    const dist = this.position.length();
    if (dist <= EARTH_RADIUS + 0.05) {
      this.alive = false;
      // Spawn spark
      spawnSpark(this.position.clone(), this.station);
    }

    // Timeout
    this.life -= dt * 0.3;
    if (this.life <= 0) this.alive = false;
  }
}

// Particle pool per station
const particlePools = new Map();
STATIONS.forEach(s => particlePools.set(s.code, []));

// Spawn timers
const spawnTimers = new Map();
STATIONS.forEach(s => spawnTimers.set(s.code, 0));

function updateParticles(dt) {
  STATIONS.forEach(station => {
    const data = stationData.get(station.code);
    const pool = particlePools.get(station.code);
    const rate = data ? (data.current / data.baseline) * 3 : 3; // particles per second
    const adjustedRate = Math.max(1, Math.min(15, rate));

    // Spawn new particles
    let timer = spawnTimers.get(station.code) + dt;
    const interval = 1.0 / adjustedRate;
    while (timer >= interval && pool.length < MAX_PARTICLES_PER_STATION) {
      const p = new CosmicRayParticle(station);
      pool.push(p);
      timer -= interval;
    }
    spawnTimers.set(station.code, timer % interval);

    // Update existing particles
    for (let i = pool.length - 1; i >= 0; i--) {
      pool[i].update(dt);
      if (!pool[i].alive) pool.splice(i, 1);
    }
  });
}

// ─── Spark System ───────────────────────────────────────────────
class Spark {
  constructor(position, station) {
    this.position = position.clone();
    this.normal = position.clone().normalize();
    this.life = SPARK_LIFE;
    this.maxLife = SPARK_LIFE;
    this.alive = true;
    this.station = station;

    // Create burst particles
    const data = stationData.get(station.code);
    const isGle = data && data.gle;
    this.burstCount = isGle ? 12 : 6;
    this.burstPositions = [];
    this.burstVelocities = [];
    this.burstColors = [];

    // Create tangent vectors for surface-level burst
    const up = this.normal;
    const tangent1 = new THREE.Vector3(1, 0, 0).cross(up).normalize();
    if (tangent1.length() < 0.01) tangent1.set(0, 1, 0).cross(up).normalize();
    const tangent2 = up.clone().cross(tangent1).normalize();

    for (let i = 0; i < this.burstCount; i++) {
      const angle = (i / this.burstCount) * Math.PI * 2 + Math.random() * 0.5;
      const speed = 0.5 + Math.random() * 1.5;
      const upSpeed = Math.random() * 0.8;
      const vel = tangent1.clone().multiplyScalar(Math.cos(angle) * speed)
        .add(tangent2.clone().multiplyScalar(Math.sin(angle) * speed))
        .add(up.clone().multiplyScalar(upSpeed));

      this.burstPositions.push(position.clone());
      this.burstVelocities.push(vel);

      if (isGle) {
        this.burstColors.push(new THREE.Color().setHSL(Math.random() * 0.1, 1, 0.7));
      } else {
        this.burstColors.push(new THREE.Color().setHSL(0.12 + Math.random() * 0.05, 0.9, 0.8));
      }
    }
  }

  update(dt) {
    if (!this.alive) return;
    this.life -= dt;
    if (this.life <= 0) {
      this.alive = false;
      return;
    }
    for (let i = 0; i < this.burstCount; i++) {
      this.burstPositions[i].add(this.burstVelocities[i].clone().multiplyScalar(dt));
      this.burstVelocities[i].multiplyScalar(0.95); // drag
    }
  }
}

function spawnSpark(position, station) {
  if (sparks.length >= MAX_SPARKS) {
    sparks.shift();
  }
  sparks.push(new Spark(position, station));
  // Trigger station pulse
  const pulse = stationPulse.get(station.code);
  if (pulse) pulse.intensity = Math.min(1.0, pulse.intensity + 0.4);
}

// ─── Render Particles & Sparks ──────────────────────────────────
let particlePointsMesh = null;
let sparkPointsMesh = null;

function initParticleRendering() {
  // Particle points
  const maxPoints = STATIONS.length * MAX_PARTICLES_PER_STATION * 6; // with trails
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxPoints * 3), 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(maxPoints * 3), 3));
  pGeo.setAttribute('size', new THREE.BufferAttribute(new Float32Array(maxPoints), 1));
  pGeo.setDrawRange(0, 0);

  const pMat = new THREE.ShaderMaterial({
    uniforms: {
      pointTexture: { value: particleTexture },
    },
    vertexShader: `
      attribute float size;
      attribute vec3 color;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * (300.0 / -mvPosition.z);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D pointTexture;
      varying vec3 vColor;
      void main() {
        vec4 texColor = texture2D(pointTexture, gl_PointCoord);
        gl_FragColor = vec4(vColor, 1.0) * texColor;
      }
    `,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
  });

  particlePointsMesh = new THREE.Points(pGeo, pMat);
  scene.add(particlePointsMesh);

  // Spark points
  const maxSparks = MAX_SPARKS * 15;
  const sGeo = new THREE.BufferGeometry();
  sGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxSparks * 3), 3));
  sGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(maxSparks * 3), 3));
  sGeo.setAttribute('size', new THREE.BufferAttribute(new Float32Array(maxSparks), 1));
  sGeo.setDrawRange(0, 0);

  const sMat = new THREE.ShaderMaterial({
    uniforms: {
      pointTexture: { value: particleTexture },
    },
    vertexShader: `
      attribute float size;
      attribute vec3 color;
      varying vec3 vColor;
      void main() {
        vColor = color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * (300.0 / -mvPosition.z);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D pointTexture;
      varying vec3 vColor;
      void main() {
        vec4 texColor = texture2D(pointTexture, gl_PointCoord);
        gl_FragColor = vec4(vColor, 1.0) * texColor;
      }
    `,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
  });

  sparkPointsMesh = new THREE.Points(sGeo, sMat);
  scene.add(sparkPointsMesh);
}

function syncParticleBuffers() {
  // Particles
  const pPos = particlePointsMesh.geometry.attributes.position.array;
  const pCol = particlePointsMesh.geometry.attributes.color.array;
  const pSize = particlePointsMesh.geometry.attributes.size.array;
  let idx = 0;

  for (const [, pool] of particlePools) {
    for (const p of pool) {
      // Main particle
      pPos[idx * 3] = p.position.x;
      pPos[idx * 3 + 1] = p.position.y;
      pPos[idx * 3 + 2] = p.position.z;
      pCol[idx * 3] = p.color.r;
      pCol[idx * 3 + 1] = p.color.g;
      pCol[idx * 3 + 2] = p.color.b;
      pSize[idx] = p.size;
      idx++;

      // Trail points — brighter, smoother falloff
      for (let t = 0; t < p.trail.length; t++) {
        const fade = (t + 1) / (p.trail.length + 1);
        const brightness = fade * fade; // quadratic for smoother tail
        pPos[idx * 3] = p.trail[t].x;
        pPos[idx * 3 + 1] = p.trail[t].y;
        pPos[idx * 3 + 2] = p.trail[t].z;
        pCol[idx * 3] = p.color.r * brightness;
        pCol[idx * 3 + 1] = p.color.g * brightness;
        pCol[idx * 3 + 2] = p.color.b * brightness;
        pSize[idx] = p.size * fade * 0.7;
        idx++;
      }
    }
  }

  particlePointsMesh.geometry.setDrawRange(0, idx);
  particlePointsMesh.geometry.attributes.position.needsUpdate = true;
  particlePointsMesh.geometry.attributes.color.needsUpdate = true;
  particlePointsMesh.geometry.attributes.size.needsUpdate = true;

  // Sparks
  const sPos = sparkPointsMesh.geometry.attributes.position.array;
  const sCol = sparkPointsMesh.geometry.attributes.color.array;
  const sSize = sparkPointsMesh.geometry.attributes.size.array;
  let sIdx = 0;

  for (const spark of sparks) {
    const fade = spark.life / spark.maxLife;
    for (let i = 0; i < spark.burstCount; i++) {
      sPos[sIdx * 3] = spark.burstPositions[i].x;
      sPos[sIdx * 3 + 1] = spark.burstPositions[i].y;
      sPos[sIdx * 3 + 2] = spark.burstPositions[i].z;
      sCol[sIdx * 3] = spark.burstColors[i].r * fade;
      sCol[sIdx * 3 + 1] = spark.burstColors[i].g * fade;
      sCol[sIdx * 3 + 2] = spark.burstColors[i].b * fade;
      sSize[sIdx] = 0.12 * fade;
      sIdx++;
    }
  }

  sparkPointsMesh.geometry.setDrawRange(0, sIdx);
  sparkPointsMesh.geometry.attributes.position.needsUpdate = true;
  sparkPointsMesh.geometry.attributes.color.needsUpdate = true;
  sparkPointsMesh.geometry.attributes.size.needsUpdate = true;

  // Clean dead sparks
  for (let i = sparks.length - 1; i >= 0; i--) {
    if (!sparks[i].alive) sparks.splice(i, 1);
  }
}

// ─── GLE Detection & Effects ────────────────────────────────────
function updateGLE(dt) {
  let anyGle = false;

  stationData.forEach((data, code) => {
    const ratio = data.current / data.baseline;
    data.gle = ratio >= GLE_THRESHOLD;
    if (data.gle) {
      anyGle = true;
      data.gleFlicker += dt * 20;
    }
  });

  const wasGle = gleActive;
  gleActive = anyGle;

  if (gleActive) {
    gleIntensity = Math.min(1, gleIntensity + dt * 3);
  } else {
    gleIntensity = Math.max(0, gleIntensity - dt * 2);
  }

  // Update station marker colors (GLE overrides pulse colors)
  stationMeshes.forEach(mesh => {
    const code = mesh.userData.stationCode;
    const data = stationData.get(code);
    if (data && data.gle) {
      const flicker = Math.sin(data.gleFlicker) * 0.5 + 0.5;
      mesh.material.color.setHSL(flicker * 0.08, 1, 0.5 + flicker * 0.3);
    } else {
      mesh.material.color.setHex(0x3f9fd6);
    }
  });

  stationLabels.forEach(sprite => {
    const code = sprite.userData.stationCode;
    const data = stationData.get(code);
    if (data && data.gle) {
      const flicker = Math.sin(data.gleFlicker * 1.3) * 0.5 + 0.5;
      sprite.material.color.setHSL(flicker * 0.08, 1, 0.6);
      // GLE pulses override normal pulse animation
      sprite.material.opacity = 0.5 + flicker * 0.5;
      const base = sprite.userData.baseScale;
      sprite.scale.setScalar(base + flicker * 0.3);
    } else {
      sprite.material.color.setHex(0x3f9fd6);
      // Normal opacity/scale handled by updateStationPulses
    }
  });

  // GLE banner — flag simulated events so they are never mistaken for a real detection
  const banner = document.getElementById('gle-banner');
  banner.classList.toggle('visible', gleActive);
  banner.classList.toggle('demo', demoMode);

  // Bloom intensity
  bloomPass.strength = 1.0 + gleIntensity * 1.5;

  // Screen noise
  if (gleIntensity > 0.01) {
    renderNoise(gleIntensity);
    noiseCanvas.style.opacity = gleIntensity * 0.3;
  } else {
    noiseCanvas.style.opacity = 0;
  }

  // Screen shake
  if (gleActive) {
    screenShake.x = (Math.random() - 0.5) * gleIntensity * 0.05;
    screenShake.y = (Math.random() - 0.5) * gleIntensity * 0.05;
  } else {
    screenShake.x *= 0.9;
    screenShake.y *= 0.9;
  }
}

function renderNoise(intensity) {
  const w = noiseCanvas.width;
  const h = noiseCanvas.height;
  const imageData = noiseCtx.createImageData(w, h);
  const data = imageData.data;

  for (let i = 0; i < data.length; i += 4) {
    const val = Math.random() * 255 * intensity;
    // Occasional scanlines
    const y = Math.floor((i / 4) / w);
    const scanline = (y % 4 === 0) ? 0.3 : 1.0;

    data[i] = val * 0.8;     // R
    data[i + 1] = val * 0.2; // G (make it reddish)
    data[i + 2] = val * 0.1; // B
    data[i + 3] = val * scanline * 0.8;
  }

  // Random horizontal glitch lines
  if (Math.random() < intensity * 0.3) {
    const glitchY = Math.floor(Math.random() * h);
    const glitchH = 1 + Math.floor(Math.random() * 3);
    for (let y = glitchY; y < Math.min(glitchY + glitchH, h); y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        data[i] = 255;
        data[i + 1] = 50 + Math.random() * 50;
        data[i + 2] = 50;
        data[i + 3] = 200;
      }
    }
  }

  noiseCtx.putImageData(imageData, 0, 0);
}

// ─── NMDB Data Fetching ─────────────────────────────────────────
const NMDB_FETCH_TIMEOUT_MS = 12000;

function setStatusBadge(isLive) {
  const badge = document.getElementById('sim-badge');
  badge.classList.toggle('visible', !isLive);
}

async function fetchNMDBData() {
  const statusEl = document.getElementById('data-status');
  const updateEl = document.getElementById('last-update');

  const now = new Date();
  const start = new Date(now.getTime() - 60 * 60 * 1000); // 1 hour ago

  const pad = (n) => String(n).padStart(2, '0');
  const stationParams = STATIONS.map(s => `stations[]=${s.code}`).join('&');

  const url = `/api/nmdb/draw_graph.php?formchk=1&${stationParams}`
    + `&output=ascii&tabchoice=ori&dtype=corr_for_pressure`
    + `&date_choice=bydate`
    + `&start_year=${start.getUTCFullYear()}&start_month=${pad(start.getUTCMonth() + 1)}`
    + `&start_day=${pad(start.getUTCDate())}&start_hour=${pad(start.getUTCHours())}`
    + `&start_min=${pad(start.getUTCMinutes())}`
    + `&end_year=${now.getUTCFullYear()}&end_month=${pad(now.getUTCMonth() + 1)}`
    + `&end_day=${pad(now.getUTCDate())}&end_hour=${pad(now.getUTCHours())}`
    + `&end_min=${pad(now.getUTCMinutes())}`
    + `&yunits=0`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NMDB_FETCH_TIMEOUT_MS);

  try {
    statusEl.innerHTML = 'Fetching NMDB data... / データ取得中...';
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    const parsed = parseNMDBResponse(text);
    if (!parsed) throw new Error('NMDB response contained no usable station data');
    statusEl.innerHTML = '<span class="live">● LIVE</span> NMDB Data';
    updateEl.textContent = `Updated: ${now.toLocaleTimeString()}`;
    setStatusBadge(true);
    return true;
  } catch (err) {
    console.warn('NMDB fetch failed, falling back to simulation:', err.message);
    statusEl.innerHTML = '<span class="demo">● SIMULATION</span> 疑似データ';
    updateEl.textContent = 'Live data unavailable / 実データ取得不可';
    setStatusBadge(false);
    initDemoData();
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function parseNMDBResponse(text) {
  const lines = text.trim().split('\n');
  let headers = null;
  let valuesParsed = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (!headers) {
      // First non-comment line is the header
      headers = trimmed.split(/[;\t]+/).map(h => h.trim()).filter(Boolean);
      continue;
    }

    const parts = trimmed.split(/[;\t]+/).map(p => p.trim());
    if (parts.length < 2) continue;

    // Skip timestamp (first column)
    for (let i = 1; i < parts.length && i < headers.length; i++) {
      const code = headers[i];
      const value = parseFloat(parts[i]);
      if (!isNaN(value) && value > 0 && stationData.has(code)) {
        const data = stationData.get(code);
        data.history.push(value);
        data.current = value;
        valuesParsed++;
        // Keep last 120 entries
        if (data.history.length > 120) data.history.shift();
      }
    }
  }

  // Recalculate baselines from history
  stationData.forEach((data) => {
    if (data.history.length > 10) {
      const sorted = [...data.history].sort((a, b) => a - b);
      // Use median as baseline (robust against outliers)
      const mid = Math.floor(sorted.length / 2);
      data.baseline = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }
  });

  return valuesParsed > 0;
}

function initDemoData() {
  // Generate realistic demo data with fluctuations
  STATIONS.forEach(station => {
    const data = stationData.get(station.code);
    for (let i = 0; i < 60; i++) {
      const noise = (Math.random() - 0.5) * data.baseline * 0.03;
      data.history.push(data.baseline + noise);
    }
    // Current value with slight variation
    data.current = data.baseline + (Math.random() - 0.5) * data.baseline * 0.04;
  });
}

function simulateDemoUpdate() {
  stationData.forEach((data) => {
    // Random walk
    const change = (Math.random() - 0.5) * data.baseline * 0.005;
    data.current = Math.max(data.baseline * 0.85, data.current + change);
    data.history.push(data.current);
    if (data.history.length > 120) data.history.shift();
  });
}

// ─── Simulate GLE for demo ──────────────────────────────────────
let gleSimTimer = 0;
let gleSimActive = false;
let gleSimStation = null;

function simulateGLEEvent(dt) {
  gleSimTimer += dt;

  // Trigger a GLE event every ~25 seconds for demo (first one at 12s)
  if (!gleSimActive && gleSimTimer > (gleSimStation ? 25 : 12)) {
    gleSimActive = true;
    gleSimTimer = 0;
    // Pick a random high-latitude station (more likely to detect GLE)
    const highLat = STATIONS.filter(s => Math.abs(s.lat) > 50);
    gleSimStation = highLat[Math.floor(Math.random() * highLat.length)];
    console.log(`[GLE SIM] Ground-Level Enhancement at ${gleSimStation.name}!`);
  }

  if (gleSimActive) {
    const data = stationData.get(gleSimStation.code);
    // Ramp up to 15% above baseline over 3 seconds
    const targetIncrease = data.baseline * 0.15;
    const rampProgress = Math.min(1, gleSimTimer / 3);
    data.current = data.baseline + targetIncrease * rampProgress
      + (Math.random() - 0.5) * data.baseline * 0.02;

    // End after 8 seconds
    if (gleSimTimer > 8) {
      gleSimActive = false;
      gleSimTimer = 0;
      data.current = data.baseline + (Math.random() - 0.5) * data.baseline * 0.02;
    }
  }
}

// ─── UI Updates ─────────────────────────────────────────────────
function updateStationPanel() {
  const panel = document.getElementById('station-panel');
  let html = '';

  STATIONS.forEach(station => {
    const data = stationData.get(station.code);
    const change = data.current / data.baseline;
    const changePercent = ((change - 1) * 100).toFixed(1);
    const isGle = data.gle;

    html += `<span class="station-row ${data.current > 0 ? 'active' : ''}">`;
    html += `<span class="station-dot ${isGle ? 'gle' : ''}"></span>`;
    html += `<span class="station-code">${station.code}</span>`;
    html += `<span class="station-count ${isGle ? 'gle' : ''}">${Math.round(data.current)}`;
    if (changePercent > 0) html += ` +${changePercent}%`;
    else html += ` ${changePercent}%`;
    html += `</span></span>`;
  });

  panel.innerHTML = html;
}

// ─── Tooltip ────────────────────────────────────────────────────
function updateTooltip() {
  const tooltip = document.getElementById('tooltip');

  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObjects(stationMeshes);

  if (intersects.length > 0) {
    const code = intersects[0].object.userData.stationCode;
    const station = STATIONS.find(s => s.code === code);
    const data = stationData.get(code);
    const change = ((data.current / data.baseline - 1) * 100).toFixed(1);
    const changeClass = data.gle ? 'up' : (change > 0 ? 'normal' : 'normal');

    tooltip.innerHTML = `
      <div class="tt-name">${station.name}</div>
      <div class="tt-code">${station.code} | ${station.lat.toFixed(1)}°, ${station.lon.toFixed(1)}°</div>
      <div class="tt-count">Count: ${Math.round(data.current)} / min</div>
      <div class="tt-change ${changeClass}">Baseline: ${Math.round(data.baseline)} (${change > 0 ? '+' : ''}${change}%)</div>
    `;

    // Position tooltip near cursor
    const rect = renderer.domElement.getBoundingClientRect();
    tooltip.style.left = (mouse.screenX || 0) + 15 + 'px';
    tooltip.style.top = (mouse.screenY || 0) + 15 + 'px';
    tooltip.classList.add('visible');
    hoveredStation = code;
  } else {
    tooltip.classList.remove('visible');
    hoveredStation = null;
  }
}

// ─── Events ─────────────────────────────────────────────────────
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
}

function onMouseMove(e) {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  mouse.screenX = e.clientX;
  mouse.screenY = e.clientY;
}

function onTouch(e) {
  if (!e.touches || e.touches.length === 0) return;
  const t = e.touches[0];
  mouse.x = (t.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(t.clientY / window.innerHeight) * 2 + 1;
  mouse.screenX = t.clientX;
  mouse.screenY = t.clientY;
}

// ─── Animation Loop ─────────────────────────────────────────────
let frameCount = 0;
let demoMode = false;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05); // cap delta
  frameCount++;

  // Update particles
  updateParticles(dt);

  // Update sparks
  sparks.forEach(s => s.update(dt));

  // Sync GPU buffers
  syncParticleBuffers();

  // Station pulse animation
  updateStationPulses(dt);

  // GLE detection & effects
  updateGLE(dt);

  // Demo mode updates
  if (demoMode) {
    if (frameCount % 60 === 0) simulateDemoUpdate();
    simulateGLEEvent(dt);
  }

  // UI (throttled)
  if (frameCount % 30 === 0) updateStationPanel();
  if (frameCount % 3 === 0) updateTooltip();

  // Apply screen shake via earthGroup offset (avoids fighting OrbitControls)
  if (gleActive) {
    earthGroup.position.set(screenShake.x * 2, screenShake.y * 2, 0);
  } else {
    earthGroup.position.lerp(new THREE.Vector3(0, 0, 0), 0.1);
  }

  controls.update();
  composer.render();
}

// ─── Init ───────────────────────────────────────────────────────
async function init() {
  initScene();
  createStars();
  createEarth();
  createStationMarkers();
  initParticleRendering();

  // Try to fetch live data
  const isLive = await fetchNMDBData();
  demoMode = !isLive;

  // Refresh data every 2 minutes if live. Keep `demoMode` in sync with each
  // refresh's real outcome so a later connectivity loss correctly re-enables
  // the simulation banner/effects instead of silently freezing on a stale LIVE state.
  if (isLive) {
    setInterval(async () => {
      demoMode = !(await fetchNMDBData());
    }, 120_000);
  }

  animate();
}

init();
