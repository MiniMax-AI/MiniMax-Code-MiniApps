import * as THREE from '../vendor/three.module.js';

const VALUE_NOISE = `
  float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float valueNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0)), f.x), f.y);
  }
`;

export function createMaterials(renderer) {
  // One repeating tile corresponds to the 3 m floor UVs supplied by buildWorld.
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e3e8e8';
  ctx.fillRect(0, 0, 128, 128);
  const glass = ctx.createLinearGradient(0, 12, 0, 112);
  glass.addColorStop(0, '#91adba');
  glass.addColorStop(1, '#496676');
  ctx.fillStyle = glass;
  for (const x of [8, 68]) ctx.fillRect(x, 12, 52, 100);
  ctx.fillStyle = '#637985';
  for (const x of [7, 33, 59, 67, 93, 119]) ctx.fillRect(x, 10, 2, 104);
  ctx.fillStyle = '#b6bfc0';
  for (const y of [9, 112, 124]) ctx.fillRect(0, y, 128, 3);
  ctx.fillStyle = '#bed0d7';
  for (const x of [10, 70]) ctx.fillRect(x, 14, 48, 2);
  const windows = new THREE.CanvasTexture(canvas);
  windows.wrapS = windows.wrapT = THREE.RepeatWrapping;
  windows.colorSpace = THREE.SRGBColorSpace;
  windows.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = glowCanvas.height = 128;
  const glow = glowCanvas.getContext('2d');
  glow.fillStyle = '#000000';
  glow.fillRect(0, 0, 128, 128);
  glow.fillStyle = '#fff1cd';
  for (const x of [8, 68]) glow.fillRect(x, 12, 52, 100);
  glow.fillStyle = '#000000';
  for (const x of [7, 33, 59, 67, 93, 119]) glow.fillRect(x, 10, 2, 104);
  const windowGlow = new THREE.CanvasTexture(glowCanvas);
  windowGlow.wrapS = windowGlow.wrapT = THREE.RepeatWrapping;
  windowGlow.colorSpace = THREE.SRGBColorSpace;
  const buildings = new THREE.MeshStandardMaterial({ map: windows, emissiveMap: windowGlow,
    emissive: 0xffd699, emissiveIntensity: 0, vertexColors: true, roughness: 0.83 });
  buildings.onBeforeCompile = shader => {
    shader.vertexShader = 'varying float vRoof;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvRoof = step(0.8, abs(normal.y));');
    shader.fragmentShader = 'varying float vRoof;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
        vec4 windowColor = texture2D(map, vMapUv);
        diffuseColor *= mix(windowColor, vec4(1.0), vRoof);
      #endif
    `).replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      totalEmissiveRadiance *= 1.0 - vRoof;
    `);
  };
  const waterTime = { value: 0 };
  const waterHorizon = { value: new THREE.Color('#b9d4e6') };
  const waterSunDir = { value: new THREE.Vector3() };
  const waterSunColor = { value: new THREE.Color('#fff1d9') };
  const waterDaylight = { value: 1 };
  const water = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.86,
    roughness: 0.22, metalness: 0.15, depthWrite: false });
  water.onBeforeCompile = shader => {
    shader.uniforms.waterTime = waterTime;
    shader.uniforms.horizonColor = waterHorizon;
    shader.uniforms.sunDir = waterSunDir;
    shader.uniforms.waterSunColor = waterSunColor;
    shader.uniforms.waterDaylight = waterDaylight;
    shader.vertexShader = 'varying vec3 vWaterWorld;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvWaterWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = `uniform float waterTime; uniform vec3 horizonColor; uniform vec3 sunDir;
      uniform vec3 waterSunColor; uniform float waterDaylight; varying vec3 vWaterWorld;\n` + shader.fragmentShader.replace(
      '#include <color_fragment>', `#include <color_fragment>
      float ripple = sin(vWaterWorld.x * 0.55 + waterTime * 1.7) * sin(vWaterWorld.z * 0.38 - waterTime);
      diffuseColor.rgb *= 0.96 + ripple * 0.075;`).replace('#include <opaque_fragment>', `
      vec3 waterView = normalize(cameraPosition - vWaterWorld);
      vec3 waterNormal = normalize(vec3(
        -0.035 * cos(vWaterWorld.x * 0.55 + waterTime * 1.7), 1.0,
        -0.025 * cos(vWaterWorld.z * 0.38 - waterTime)));
      float fresnel = pow(1.0 - clamp(dot(waterView, waterNormal), 0.0, 1.0), 5.0);
      outgoingLight = mix(outgoingLight, horizonColor, fresnel * 0.6);
      float sunGlint = pow(max(dot(reflect(-waterView, waterNormal), -sunDir), 0.0), 160.0);
      outgoingLight += waterSunColor * sunGlint * waterDaylight * 1.2;
      #include <opaque_fragment>
    `);
  };
  const surface = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  surface.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 vSurfaceXZ;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvSurfaceXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = `varying vec2 vSurfaceXZ;\n${VALUE_NOISE}\n` + shader.fragmentShader.replace(
      '#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb *= 1.0 + (valueNoise(vSurfaceXZ * 7.0) * 2.0 - 1.0) * 0.04;`);
  };
  return { buildings, water, waterTime, waterHorizon, waterSunDir, waterSunColor, waterDaylight, surface,
    tower: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.4, roughness: 0.45 }) };
}

export function createSky() {
  return new THREE.Mesh(new THREE.SphereGeometry(16000, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { zenith: { value: new THREE.Color('#3f86c9') }, horizon: { value: new THREE.Color('#b9d4e6') },
      sunDir: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Color('#fff1d9') },
      cloudColor: { value: new THREE.Color('#ffffff') }, daylight: { value: 1 }, night: { value: 0 } },
    vertexShader: 'varying vec3 vDirection; void main() { vDirection = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 zenith; uniform vec3 horizon; uniform vec3 sunDir;
      uniform vec3 sunColor; uniform vec3 cloudColor; uniform float daylight; uniform float night;
      varying vec3 vDirection;
      ${VALUE_NOISE}
      float fbm(vec2 p) {
        float sum = 0.0, amplitude = 0.5;
        for (int i = 0; i < 4; i++) {
          sum += amplitude * valueNoise(p);
          p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.03 + 17.0;
          amplitude *= 0.5;
        }
        return sum;
      }
      void main() {
        vec3 direction = normalize(vDirection);
        float h = direction.y;
        vec3 color = mix(horizon, zenith, pow(max(h, 0.0), 0.55));
        // sunDir follows the light ray (position -> target); the visible sun lies opposite it.
        float alignment = max(dot(direction, -sunDir), 0.0);
        float disk = smoothstep(0.99980, 0.99994, alignment);
        float halo = pow(alignment, 64.0) * 0.3 + pow(alignment, 8.0) * 0.06;
        color += sunColor * (disk * 3.0 + halo) * daylight;
        float upper = smoothstep(0.05, 0.3, h);
        vec2 cloudUV = direction.xz / max(h, 0.08) * 2.8;
        float clouds = smoothstep(0.46, 0.7, fbm(cloudUV)) * upper;
        color = mix(color, cloudColor, clouds * mix(0.8, 0.12, night) * 0.8);
        vec2 starUV = vec2(atan(direction.z, direction.x) * 0.15915494 + 0.5, h) * vec2(1100.0, 550.0);
        float star = step(0.9975, hash21(floor(starUV))) *
          (1.0 - smoothstep(0.06, 0.3, length(fract(starUV) - 0.5)));
        color += vec3(0.7, 0.82, 1.0) * star * night * upper;
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
}

export function createLandmarkLabel(name) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = '26px "Microsoft YaHei", sans-serif';
  canvas.width = Math.ceil(ctx.measureText(name).width) + 32;
  canvas.height = 52;
  ctx.fillStyle = '#183b4be6';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = '26px "Microsoft YaHei", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f3f8fb';
  ctx.fillText(name, 16, 26);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false }));
  sprite.scale.set(canvas.width * 0.25, 13, 1);
  return sprite;
}
