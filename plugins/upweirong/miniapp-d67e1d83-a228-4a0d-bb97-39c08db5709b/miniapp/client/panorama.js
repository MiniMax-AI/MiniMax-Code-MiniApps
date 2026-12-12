/**
 * 720° equirectangular panorama renderer.
 *
 * Renders the panorama with a full-screen ray-cast fragment shader, so no
 * sphere geometry or UV seams are involved. Supports drag panning with
 * inertia, wheel and pinch zoom, auto rotation, device orientation control and
 * projected hotspot markers.
 */

const VERTEX_SHADER = `
attribute vec2 aPosition;
varying vec2 vNdc;
void main() {
  vNdc = aPosition;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
varying vec2 vNdc;
uniform sampler2D uTexture;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uYaw;
uniform float uPitch;
const float PI = 3.141592653589793;
void main() {
  vec3 dir = normalize(vec3(vNdc.x * uTanHalfFov * uAspect, vNdc.y * uTanHalfFov, -1.0));
  float cp = cos(uPitch);
  float sp = sin(uPitch);
  vec3 p = vec3(dir.x, dir.y * cp - dir.z * sp, dir.y * sp + dir.z * cp);
  float cy = cos(uYaw);
  float sy = sin(uYaw);
  vec3 w = vec3(p.x * cy - p.z * sy, p.y, p.x * sy + p.z * cy);
  float u = 0.5 + atan(w.x, -w.z) / (2.0 * PI);
  float v = 0.5 - asin(clamp(w.y, -1.0, 1.0)) / PI;
  gl_FragColor = texture2D(uTexture, vec2(u, v));
}
`;

const MIN_FOV = (18 * Math.PI) / 180;
const MAX_FOV = (120 * Math.PI) / 180;
const DEFAULT_FOV = (72 * Math.PI) / 180;
const HALF_PI = Math.PI / 2;

export class PanoramaViewer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ onHotspotClick?: (hotspot: any) => void, onSurfaceClick?: (point: { yaw: number, pitch: number }) => void }} [options]
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.options = options;

    this.yaw = 0;
    this.pitch = 0;
    this.fovY = DEFAULT_FOV;
    this.autoRotate = false;
    this.autoRotateSpeed = 0.07;
    this.gyroEnabled = false;
    this.gyroBase = null;

    this.hotspots = [];
    this.hotspotLayer = null;
    this.hotspotElements = new Map();

    this.texture = null;
    this.textureReady = false;
    this.destroyed = false;

    this.dragging = false;
    this.pointers = new Map();
    this.lastX = 0;
    this.lastY = 0;
    this.lastMoveAt = 0;
    this.velocityYaw = 0;
    this.velocityPitch = 0;
    this.pinchDistance = 0;
    this.pinchFov = DEFAULT_FOV;
    this.movedDuringGesture = false;

    this.frameHandle = null;
    this.lastFrameAt = 0;

    this.initContext();
    this.initProgram();
    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
    this.lastFrameAt = performance.now();
    this.frameHandle = requestAnimationFrame(() => this.loop());
  }

  initContext() {
    const attributes = { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false };
    const gl =
      this.canvas.getContext('webgl2', attributes) ||
      this.canvas.getContext('webgl', attributes) ||
      this.canvas.getContext('experimental-webgl', attributes);
    if (!gl) throw new Error('当前环境不支持 WebGL，无法渲染全景');
    this.gl = gl;
  }

  initProgram() {
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`全景渲染器初始化失败：${gl.getProgramInfoLog(program) || '未知错误'}`);
    }
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    this.program = program;
    this.uniforms = {
      uTexture: gl.getUniformLocation(program, 'uTexture'),
      uTanHalfFov: gl.getUniformLocation(program, 'uTanHalfFov'),
      uAspect: gl.getUniformLocation(program, 'uAspect'),
      uYaw: gl.getUniformLocation(program, 'uYaw'),
      uPitch: gl.getUniformLocation(program, 'uPitch'),
    };

    gl.clearColor(0.043, 0.047, 0.055, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  bindEvents() {
    this.onPointerDown = (event) => this.handlePointerDown(event);
    this.onPointerMove = (event) => this.handlePointerMove(event);
    this.onPointerUp = (event) => this.handlePointerUp(event);
    this.onWheel = (event) => this.handleWheel(event);
    this.onKeyDown = (event) => this.handleKeyDown(event);
    this.onDoubleClick = () => this.resetZoom();

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('keydown', this.onKeyDown);
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
  }

  /**
   * @param {string} url
   * @returns {Promise<{ width: number, height: number }>}
   */
  async setImage(url) {
    const image = await loadImageElement(url);
    this.uploadTexture(image);
    this.textureReady = true;
    return { width: image.naturalWidth, height: image.naturalHeight };
  }

  uploadTexture(image) {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);

    const powerOfTwo = isPowerOfTwo(image.naturalWidth) && isPowerOfTwo(image.naturalHeight);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, powerOfTwo ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      powerOfTwo ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (powerOfTwo) gl.generateMipmap(gl.TEXTURE_2D);
    this.texture = texture;
  }

  /**
   * @param {{ yaw?: number, pitch?: number }} [view]
   */
  setView(view = {}) {
    if (Number.isFinite(view.yaw)) this.yaw = view.yaw;
    if (Number.isFinite(view.pitch)) {
      this.pitch = Math.max(-HALF_PI + 0.02, Math.min(HALF_PI - 0.02, view.pitch));
    }
    this.velocityYaw = 0;
    this.velocityPitch = 0;
  }

  /**
   * @param {Array<{ id: string, label: string, yaw: number, pitch: number, targetSceneId: string }>} hotspots
   * @param {HTMLElement | null} layer
   */
  setHotspots(hotspots, layer) {
    this.hotspots = Array.isArray(hotspots) ? hotspots : [];
    this.hotspotLayer = layer ?? null;
    this.hotspotElements.clear();
    if (!this.hotspotLayer) return;
    this.hotspotLayer.textContent = '';
    for (const hotspot of this.hotspots) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'hotspot';
      button.dataset.hotspotId = hotspot.id;
      button.setAttribute('aria-label', `跳转到 ${hotspot.label}`);
      const dot = document.createElement('span');
      dot.className = 'hotspot__dot';
      dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'hotspot__label';
      label.textContent = hotspot.label;
      button.append(dot, label);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        this.options.onHotspotClick?.(hotspot);
      });
      this.hotspotLayer.append(button);
      this.hotspotElements.set(hotspot.id, button);
    }
  }

  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
  }

  resetZoom() {
    this.fovY = DEFAULT_FOV;
  }

  /**
   * @returns {Promise<{ ok: boolean, message?: string }>}
   */
  async enableGyro() {
    const Orientation = window.DeviceOrientationEvent;
    if (!Orientation) return { ok: false, message: '当前设备没有方向传感器' };
    try {
      if (typeof Orientation.requestPermission === 'function') {
        const permission = await Orientation.requestPermission();
        if (permission !== 'granted') return { ok: false, message: '未获得传感器权限' };
      }
    } catch {
      return { ok: false, message: '无法启用方向传感器' };
    }
    this.gyroEnabled = true;
    this.gyroBase = null;
    this.gyroBaseYaw = this.yaw;
    this.gyroBasePitch = this.pitch;
    window.addEventListener('deviceorientation', this.handleOrientation);
    return { ok: true };
  }

  disableGyro() {
    this.gyroEnabled = false;
    this.gyroBase = null;
    window.removeEventListener('deviceorientation', this.handleOrientation);
  }

  handleOrientation = (event) => {
    if (!this.gyroEnabled) return;
    const alpha = Number(event.alpha);
    const beta = Number(event.beta);
    if (!Number.isFinite(alpha) || !Number.isFinite(beta)) return;
    if (!this.gyroBase) {
      this.gyroBase = { alpha, beta };
      this.gyroBaseYaw = this.yaw;
      this.gyroBasePitch = this.pitch;
      return;
    }
    const deltaAlpha = shortestAngle(alpha - this.gyroBase.alpha);
    this.yaw = this.gyroBaseYaw + deltaAlpha;
    this.pitch = Math.max(
      -HALF_PI + 0.02,
      Math.min(HALF_PI - 0.02, this.gyroBasePitch + (beta - this.gyroBase.beta)),
    );
  };

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width * ratio));
    const height = Math.max(1, Math.round(rect.height * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
  }

  handlePointerDown(event) {
    this.canvas.setPointerCapture?.(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.movedDuringGesture = false;
    if (this.pointers.size === 1) {
      this.dragging = true;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      this.lastMoveAt = performance.now();
      this.velocityYaw = 0;
      this.velocityPitch = 0;
      this.autoRotate = false;
    } else if (this.pointers.size === 2) {
      this.dragging = false;
      this.pinchDistance = this.pointerDistance();
      this.pinchFov = this.fovY;
    }
  }

  handlePointerMove(event) {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 2) {
      const distance = this.pointerDistance();
      if (this.pinchDistance > 0 && distance > 0) {
        this.fovY = clamp(this.pinchFov * (this.pinchDistance / distance), MIN_FOV, MAX_FOV);
      }
      return;
    }
    if (!this.dragging) return;
    const deltaX = event.clientX - this.lastX;
    const deltaY = event.clientY - this.lastY;
    if (deltaX || deltaY) this.movedDuringGesture = true;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.applyDrag(deltaX, deltaY);
  }

  handlePointerUp(event) {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    this.canvas.releasePointerCapture?.(event.pointerId);
    if (this.pointers.size < 2) this.pinchDistance = 0;
    if (this.pointers.size === 0) {
      this.dragging = false;
      if (!this.movedDuringGesture) {
        const point = this.unprojectFromClient(event.clientX, event.clientY);
        if (point) this.options.onSurfaceClick?.(point);
      }
    }
  }

  handleWheel(event) {
    event.preventDefault();
    const factor = Math.exp(event.deltaY * 0.0012);
    this.fovY = clamp(this.fovY * factor, MIN_FOV, MAX_FOV);
  }

  handleKeyDown(event) {
    const step = this.fovY * 0.12;
    switch (event.key) {
      case 'ArrowLeft':
        this.yaw -= step;
        event.preventDefault();
        break;
      case 'ArrowRight':
        this.yaw += step;
        event.preventDefault();
        break;
      case 'ArrowUp':
        this.pitch = Math.min(HALF_PI - 0.02, this.pitch + step * 0.6);
        event.preventDefault();
        break;
      case 'ArrowDown':
        this.pitch = Math.max(-HALF_PI + 0.02, this.pitch - step * 0.6);
        event.preventDefault();
        break;
      case '+':
      case '=':
        this.fovY = clamp(this.fovY * 0.82, MIN_FOV, MAX_FOV);
        event.preventDefault();
        break;
      case '-':
      case '_':
        this.fovY = clamp(this.fovY * 1.22, MIN_FOV, MAX_FOV);
        event.preventDefault();
        break;
      case 'Home':
        this.setView({ yaw: 0, pitch: 0 });
        event.preventDefault();
        break;
      default:
        break;
    }
  }

  applyDrag(deltaX, deltaY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const visibleWidth = 2 * Math.atan(Math.tan(this.fovY / 2) * (rect.width / rect.height));
    // The panorama follows the cursor: dragging right moves the image right, so
    // the camera yaw has to decrease to reveal the content on the left.
    const yawDelta = -(deltaX / rect.width) * visibleWidth;
    const pitchDelta = (deltaY / rect.height) * this.fovY;
    this.yaw += yawDelta;
    this.pitch = Math.max(-HALF_PI + 0.02, Math.min(HALF_PI - 0.02, this.pitch + pitchDelta));

    const now = performance.now();
    const elapsed = Math.max(1, now - this.lastMoveAt);
    this.lastMoveAt = now;
    this.velocityYaw = (yawDelta / elapsed) * 16;
    this.velocityPitch = (pitchDelta / elapsed) * 16;
  }

  pointerDistance() {
    const points = [...this.pointers.values()];
    if (points.length < 2) return 0;
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  }

  /**
   * @param {number} clientX
   * @param {number} clientY
   * @returns {{ yaw: number, pitch: number } | null}
   */
  unprojectFromClient(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    return this.unproject(ndcX, ndcY);
  }

  /**
   * @param {number} ndcX
   * @param {number} ndcY
   * @returns {{ yaw: number, pitch: number }}
   */
  unproject(ndcX, ndcY) {
    const tanHalf = Math.tan(this.fovY / 2);
    const aspect = this.canvas.width / this.canvas.height || 1;
    const x = ndcX * tanHalf * aspect;
    const y = ndcY * tanHalf;
    const z = -1;
    const length = Math.hypot(x, y, z) || 1;
    const dirX = x / length;
    const dirY = y / length;
    const dirZ = z / length;

    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const pX = dirX;
    const pY = dirY * cp - dirZ * sp;
    const pZ = dirY * sp + dirZ * cp;

    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const wX = pX * cy - pZ * sy;
    const wY = pY;
    const wZ = pX * sy + pZ * cy;

    const u = 0.5 + Math.atan2(wX, -wZ) / (Math.PI * 2);
    const v = 0.5 - Math.asin(Math.max(-1, Math.min(1, wY))) / Math.PI;
    return {
      yaw: normalizeAngle((u - 0.5) * Math.PI * 2),
      pitch: Math.max(-HALF_PI, Math.min(HALF_PI, (0.5 - v) * Math.PI)),
    };
  }

  /**
   * @param {number} yaw
   * @param {number} pitch
   * @returns {{ visible: boolean, x: number, y: number }}
   */
  projectHotspot(yaw, pitch) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { visible: false, x: 0, y: 0 };
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const wX = cp * Math.sin(yaw);
    const wY = sp;
    const wZ = -cp * Math.cos(yaw);

    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    let vX = wX * cy + wZ * sy;
    let vY = wY;
    let vZ = -wX * sy + wZ * cy;

    const c2 = Math.cos(this.pitch);
    const s2 = Math.sin(this.pitch);
    const nY = vY * c2 + vZ * s2;
    const nZ = -vY * s2 + vZ * c2;
    vY = nY;
    vZ = nZ;

    if (vZ >= -1e-4) return { visible: false, x: 0, y: 0 };
    const tanHalf = Math.tan(this.fovY / 2);
    const aspect = rect.width / rect.height;
    const ndcX = vX / -vZ / (tanHalf * aspect);
    const ndcY = vY / -vZ / tanHalf;
    if (ndcX < -1.2 || ndcX > 1.2 || ndcY < -1.2 || ndcY > 1.2) {
      return { visible: false, x: 0, y: 0 };
    }
    return {
      visible: true,
      x: (ndcX * 0.5 + 0.5) * rect.width,
      y: (0.5 - ndcY * 0.5) * rect.height,
    };
  }

  updateHotspotMarkers() {
    if (!this.hotspotLayer) return;
    for (const hotspot of this.hotspots) {
      const element = this.hotspotElements.get(hotspot.id);
      if (!element) continue;
      const point = this.projectHotspot(hotspot.yaw, hotspot.pitch);
      if (!point.visible) {
        element.hidden = true;
        continue;
      }
      element.hidden = false;
      element.style.left = `${point.x}px`;
      element.style.top = `${point.y}px`;
    }
  }

  loop() {
    if (this.destroyed) return;
    this.frameHandle = requestAnimationFrame(() => this.loop());
    const now = performance.now();
    const delta = Math.min(0.05, (now - this.lastFrameAt) / 1000);
    this.lastFrameAt = now;

    if (!this.dragging && !this.gyroEnabled) {
      if (Math.abs(this.velocityYaw) > 1e-4 || Math.abs(this.velocityPitch) > 1e-4) {
        this.yaw += this.velocityYaw;
        this.pitch = Math.max(
          -HALF_PI + 0.02,
          Math.min(HALF_PI - 0.02, this.pitch + this.velocityPitch),
        );
        this.velocityYaw *= 0.92;
        this.velocityPitch *= 0.92;
      } else {
        this.velocityYaw = 0;
        this.velocityPitch = 0;
      }
      if (this.autoRotate) this.yaw += this.autoRotateSpeed * delta;
    }

    this.updateHotspotMarkers();
    this.draw();
  }

  draw() {
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.texture || !this.textureReady) return;
    gl.useProgram(this.program);
    gl.uniform1f(this.uniforms.uTanHalfFov, Math.tan(this.fovY / 2));
    gl.uniform1f(this.uniforms.uAspect, this.canvas.width / this.canvas.height || 1);
    gl.uniform1f(this.uniforms.uYaw, this.yaw);
    gl.uniform1f(this.uniforms.uPitch, this.pitch);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.uniforms.uTexture, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy() {
    this.destroyed = true;
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.resizeObserver?.disconnect();
    this.disableGyro();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('keydown', this.onKeyDown);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    if (this.texture) this.gl.deleteTexture(this.texture);
    this.texture = null;
  }
}

/**
 * @param {WebGLRenderingContext} gl
 * @param {number} type
 * @param {string} source
 * @returns {WebGLShader}
 */
function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || '未知错误';
    gl.deleteShader(shader);
    throw new Error(`全景渲染器着色器编译失败：${log}`);
  }
  return shader;
}

/**
 * @param {string} url
 * @returns {Promise<HTMLImageElement>}
 */
function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('全景图片加载失败'));
    image.src = url;
  });
}

/**
 * @param {number} value
 * @returns {boolean}
 */
function isPowerOfTwo(value) {
  return value > 0 && (value & (value - 1)) === 0;
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

/**
 * @param {number} value
 * @returns {number}
 */
function normalizeAngle(value) {
  const wrapped = value % (Math.PI * 2);
  if (wrapped > Math.PI) return wrapped - Math.PI * 2;
  if (wrapped < -Math.PI) return wrapped + Math.PI * 2;
  return wrapped;
}

/**
 * @param {number} value
 * @returns {number}
 */
function shortestAngle(value) {
  return normalizeAngle(value);
}
