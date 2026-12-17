import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { httpError } from './errors.mjs';
import { extensionForMime, MAX_IMAGE_BYTES } from './media.mjs';

const STATE_VERSION = 1;
const ALBUM_ID_PATTERN = /^alb-[a-z0-9]{12}$/;
const SCENE_ID_PATTERN = /^scn-[a-z0-9]{12}$/;
const MEDIA_FILE_PATTERN = /^(scn-[a-z0-9]{12}(?:-thumb)?)\.(jpg|png|webp|bmp)$/;
const MAX_TITLE_LENGTH = 120;
const MAX_TEXT_LENGTH = 2000;
const HALF_PI = Math.PI / 2;

/**
 * Create the single domain service that owns every durable mutation.
 * @param {import('./miniapp-api.js').MiniAppContext} context
 */
export async function createLibraryService(context) {
  const dataDir = context.dataDir;
  const mediaDir = join(dataDir, 'media');
  const statePath = join(dataDir, 'library.json');
  await mkdir(mediaDir, { recursive: true });

  let state = await readState();
  const eventClients = new Set();

  async function readState() {
    try {
      const raw = await readFile(statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.albums)) {
        return {
          version: STATE_VERSION,
          albums: parsed.albums.map((album) => ({
            ...album,
            scenes: Array.isArray(album.scenes)
              ? album.scenes.map((scene) => ({
                  ...scene,
                  hotspots: Array.isArray(scene.hotspots) ? scene.hotspots : [],
                }))
              : [],
          })),
        };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        context.logger.warn('miniapp.library.read_failed', {
          message: String(error?.message ?? error),
        });
      }
    }
    return { version: STATE_VERSION, albums: [] };
  }

  async function persist() {
    const tmpPath = join(dataDir, `library.${process.pid}.tmp`);
    await writeFile(tmpPath, JSON.stringify(state), 'utf8');
    await rename(tmpPath, statePath);
  }

  function broadcast(payload) {
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of eventClients) {
      try {
        client.write(frame);
      } catch {
        eventClients.delete(client);
      }
    }
  }

  async function commit() {
    await persist();
    broadcast({ type: 'library.updated', at: Date.now() });
  }

  function snapshot() {
    return JSON.parse(JSON.stringify(state));
  }

  function findAlbum(albumId) {
    return state.albums.find((album) => album.id === albumId) ?? null;
  }

  function findScene(sceneId) {
    for (const album of state.albums) {
      const scene = album.scenes.find((item) => item.id === sceneId);
      if (scene) return { album, scene };
    }
    return null;
  }

  function requireAlbum(albumId) {
    if (!ALBUM_ID_PATTERN.test(albumId)) {
      throw httpError(400, 'invalid_album_id', '专辑编号不合法');
    }
    const album = findAlbum(albumId);
    if (!album) throw httpError(404, 'album_not_found', '专辑不存在或已被删除');
    return album;
  }

  function requireScene(sceneId) {
    if (!SCENE_ID_PATTERN.test(sceneId)) {
      throw httpError(400, 'invalid_scene_id', '场景编号不合法');
    }
    const found = findScene(sceneId);
    if (!found) throw httpError(404, 'scene_not_found', '场景不存在或已被删除');
    return found;
  }

  async function writeMedia(sceneId, variant, bytes, mime) {
    const extension = extensionForMime(mime);
    const fileName = variant === 'thumb' ? `${sceneId}-thumb${extension}` : `${sceneId}${extension}`;
    await writeFile(join(mediaDir, fileName), bytes);
    return { file: fileName, mime, bytes: bytes.length };
  }

  async function removeMedia(fileName) {
    if (!fileName || !MEDIA_FILE_PATTERN.test(fileName)) return;
    await unlink(join(mediaDir, fileName)).catch(() => undefined);
  }

  async function createAlbum(input = {}) {
    const album = {
      id: `alb-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      title: cleanTitle(input.title) || '未命名专辑',
      description: cleanText(input.description),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      scenes: [],
    };
    state.albums.unshift(album);
    await commit();
    return album;
  }

  async function updateAlbum(albumId, patch = {}) {
    const album = requireAlbum(albumId);
    if (typeof patch.title === 'string') {
      const title = cleanTitle(patch.title);
      if (!title) throw httpError(400, 'invalid_title', '专辑名称不能为空');
      album.title = title;
    }
    if (typeof patch.description === 'string') {
      album.description = cleanText(patch.description);
    }
    album.updatedAt = Date.now();
    await commit();
    return album;
  }

  async function deleteAlbum(albumId) {
    const album = requireAlbum(albumId);
    for (const scene of album.scenes) {
      await removeMedia(scene.image?.file);
      await removeMedia(scene.thumb?.file);
    }
    state.albums = state.albums.filter((item) => item.id !== albumId);
    await commit();
  }

  async function createScene(albumId, input = {}) {
    const album = requireAlbum(albumId);
    const bytes = input.bytes;
    if (!bytes || !bytes.length) throw httpError(400, 'empty_image', '图片内容为空');
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw httpError(413, 'image_too_large', '图片体积超过 40MB 上限');
    }
    const mime = input.mime || 'image/jpeg';
    const sceneId = `scn-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const image = await writeMedia(sceneId, 'image', bytes, mime);
    image.width = Number.isFinite(input.width) ? input.width : null;
    image.height = Number.isFinite(input.height) ? input.height : null;
    const scene = {
      id: sceneId,
      title: cleanTitle(input.title) || '未命名场景',
      description: cleanText(input.description),
      image,
      thumb: null,
      source: input.source ?? { kind: 'upload' },
      initialYaw: Number.isFinite(input.initialYaw) ? input.initialYaw : 0,
      initialPitch: Number.isFinite(input.initialPitch) ? input.initialPitch : 0,
      hotspots: normalizeHotspots(input.hotspots ?? [], sceneId),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    album.scenes.push(scene);
    album.updatedAt = Date.now();
    await commit();
    return scene;
  }

  async function updateScene(sceneId, patch = {}) {
    const { album, scene } = requireScene(sceneId);
    if (typeof patch.title === 'string') {
      const title = cleanTitle(patch.title);
      if (!title) throw httpError(400, 'invalid_title', '场景名称不能为空');
      scene.title = title;
    }
    if (typeof patch.description === 'string') {
      scene.description = cleanText(patch.description);
    }
    if (Number.isFinite(patch.initialYaw)) {
      scene.initialYaw = normalizeAngle(patch.initialYaw);
    }
    if (Number.isFinite(patch.initialPitch)) {
      scene.initialPitch = Math.max(-HALF_PI, Math.min(HALF_PI, patch.initialPitch));
    }
    if (Array.isArray(patch.hotspots)) {
      scene.hotspots = normalizeHotspots(patch.hotspots, sceneId);
    }
    scene.updatedAt = Date.now();
    album.updatedAt = Date.now();
    await commit();
    return scene;
  }

  async function deleteScene(sceneId) {
    const { album, scene } = requireScene(sceneId);
    await removeMedia(scene.image?.file);
    await removeMedia(scene.thumb?.file);
    album.scenes = album.scenes.filter((item) => item.id !== sceneId);
    album.updatedAt = Date.now();
    await commit();
  }

  // The list has to name every scene of the album exactly once, so a stale
  // client cannot drop a scene from the album by accident.
  async function reorderScenes(albumId, sceneIds) {
    const album = requireAlbum(albumId);
    if (!Array.isArray(sceneIds) || !sceneIds.length) {
      throw httpError(400, 'invalid_scene_order', '场景顺序不合法');
    }
    const byId = new Map(album.scenes.map((scene) => [scene.id, scene]));
    if (sceneIds.length !== byId.size) {
      throw httpError(400, 'invalid_scene_order', '场景顺序必须包含该专辑的全部场景');
    }
    const ordered = [];
    for (const sceneId of sceneIds) {
      const scene = typeof sceneId === 'string' ? byId.get(sceneId) : undefined;
      if (!scene) throw httpError(400, 'invalid_scene_order', '场景顺序包含未知场景');
      byId.delete(scene.id);
      ordered.push(scene);
    }
    if (byId.size) throw httpError(400, 'invalid_scene_order', '场景顺序缺少场景');
    album.scenes = ordered;
    album.updatedAt = Date.now();
    await commit();
    return album;
  }

  // The position is counted from 1 and the new order is derived from the
  // order the server holds, so a client that works with an outdated list
  // cannot lose a scene.
  async function moveSceneToPosition(albumId, sceneId, position) {
    const album = requireAlbum(albumId);
    if (!SCENE_ID_PATTERN.test(String(sceneId ?? ''))) {
      throw httpError(400, 'invalid_scene_id', '场景编号不合法');
    }
    const index = album.scenes.findIndex((scene) => scene.id === sceneId);
    if (index < 0) throw httpError(404, 'scene_not_found', '场景不存在或已被删除');
    const target = Number(position);
    if (!Number.isInteger(target) || target < 1 || target > album.scenes.length) {
      throw httpError(400, 'invalid_scene_position', '场景序号超出范围');
    }
    const [scene] = album.scenes.splice(index, 1);
    album.scenes.splice(target - 1, 0, scene);
    album.updatedAt = Date.now();
    await commit();
    return album;
  }

  async function replaceSceneImage(sceneId, input = {}) {
    const { album, scene } = requireScene(sceneId);
    const bytes = input.bytes;
    if (!bytes || !bytes.length) throw httpError(400, 'empty_image', '图片内容为空');
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw httpError(413, 'image_too_large', '图片体积超过 40MB 上限');
    }
    const previous = scene.image?.file;
    const image = await writeMedia(sceneId, 'image', bytes, input.mime || 'image/jpeg');
    image.width = Number.isFinite(input.width) ? input.width : null;
    image.height = Number.isFinite(input.height) ? input.height : null;
    scene.image = image;
    scene.updatedAt = Date.now();
    album.updatedAt = Date.now();
    await commit();
    if (previous && previous !== image.file) await removeMedia(previous);
    return scene;
  }

  async function setSceneThumb(sceneId, input = {}) {
    const { album, scene } = requireScene(sceneId);
    const bytes = input.bytes;
    if (!bytes || !bytes.length) throw httpError(400, 'empty_image', '缩略图内容为空');
    const previous = scene.thumb?.file;
    const thumb = await writeMedia(sceneId, 'thumb', bytes, input.mime || 'image/jpeg');
    thumb.width = Number.isFinite(input.width) ? input.width : null;
    thumb.height = Number.isFinite(input.height) ? input.height : null;
    scene.thumb = thumb;
    scene.updatedAt = Date.now();
    album.updatedAt = Date.now();
    await commit();
    if (previous && previous !== thumb.file) await removeMedia(previous);
    return scene;
  }

  async function readMedia(sceneId, variant) {
    const { scene } = requireScene(sceneId);
    const entry = variant === 'thumb' ? scene.thumb : scene.image;
    if (!entry?.file) {
      if (variant === 'thumb' && scene.image?.file) return readMedia(sceneId, 'image');
      throw httpError(404, 'media_not_found', '图片尚未就绪');
    }
    if (!MEDIA_FILE_PATTERN.test(entry.file)) {
      throw httpError(404, 'media_not_found', '图片尚未就绪');
    }
    const bytes = await readFile(join(mediaDir, entry.file));
    return { bytes, mime: entry.mime || 'image/jpeg' };
  }

  function openEvents(request, response) {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write('retry: 3000\n\n');
    eventClients.add(response);
    const cleanup = () => {
      eventClients.delete(response);
    };
    request.on('close', cleanup);
    response.on('close', cleanup);
    response.on('error', cleanup);
  }

  function close() {
    for (const client of eventClients) {
      try {
        client.end();
      } catch {
        /* the socket is already gone */
      }
    }
    eventClients.clear();
  }

  return {
    snapshot,
    createAlbum,
    updateAlbum,
    deleteAlbum,
    createScene,
    updateScene,
    deleteScene,
    reorderScenes,
    moveSceneToPosition,
    replaceSceneImage,
    setSceneThumb,
    readMedia,
    openEvents,
    close,
    get albums() {
      return state.albums;
    },
    get mediaDir() {
      return mediaDir;
    },
  };
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanTitle(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanText(value) {
  return String(value ?? '').trim().slice(0, MAX_TEXT_LENGTH);
}

/**
 * @param {number} value
 * @returns {number}
 */
function normalizeAngle(value) {
  const wrapped = Number(value) % (Math.PI * 2);
  return wrapped > Math.PI ? wrapped - Math.PI * 2 : wrapped < -Math.PI ? wrapped + Math.PI * 2 : wrapped;
}

/**
 * @param {unknown} hotspots
 * @param {string} ownerSceneId
 */
function normalizeHotspots(hotspots, ownerSceneId) {
  const list = Array.isArray(hotspots) ? hotspots : [];
  const result = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const targetSceneId = String(item.targetSceneId ?? '');
    if (!SCENE_ID_PATTERN.test(targetSceneId)) continue;
    if (targetSceneId === ownerSceneId) continue;
    const yaw = Number(item.yaw);
    const pitch = Number(item.pitch);
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) continue;
    result.push({
      id: /^hs-[a-z0-9]{12}$/.test(String(item.id ?? ''))
        ? String(item.id)
        : `hs-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      label: cleanTitle(item.label) || '跳转',
      yaw: normalizeAngle(yaw),
      pitch: Math.max(-HALF_PI, Math.min(HALF_PI, pitch)),
      targetSceneId,
    });
    if (result.length >= 32) break;
  }
  return result;
}
