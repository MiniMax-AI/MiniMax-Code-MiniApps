/**
 * Client side image preparation.
 *
 * Panoramas are normalised to a 2:1 equirectangular frame with a power of two
 * width. That keeps the texture tileable, keeps the WebGL sampler happy on
 * every GPU, and gives every scene the same viewing geometry.
 *
 * The widest frame is 2048 px: a case library grows into the thousands, and
 * 2048 px is about a quarter of the bytes of a 4096 px frame for a difference
 * that is hard to see in the viewer.
 */

const TARGET_WIDTHS = [2048, 1024];
const THUMBNAIL_WIDTH = 512;
const JPEG_QUALITY = 0.86;
const THUMBNAIL_QUALITY = 0.8;

/**
 * @param {Blob | HTMLImageElement | ImageBitmap} source
 * @returns {Promise<ImageBitmap>}
 */
export async function decodeImage(source) {
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) return source;
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(source);
    } catch {
      /* fall through to the HTMLImageElement path */
    }
  }
  const blob = source instanceof Blob ? source : await blobFromImage(source);
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('无法解码该图片'));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * @param {HTMLImageElement} image
 * @returns {Promise<Blob>}
 */
async function blobFromImage(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY);
}

/**
 * Normalise a panorama into a 2:1 equirectangular JPEG.
 * @param {Blob | HTMLImageElement} source
 * @returns {Promise<{ blob: Blob, width: number, height: number }>}
 */
export async function normalizePanorama(source) {
  const bitmap = await decodeImage(source);
  const sourceWidth = bitmap.width || bitmap.naturalWidth;
  const sourceHeight = bitmap.height || bitmap.naturalHeight;
  if (!sourceWidth || !sourceHeight) throw new Error('图片尺寸无效');

  let targetWidth = TARGET_WIDTHS[TARGET_WIDTHS.length - 1];
  for (const candidate of TARGET_WIDTHS) {
    if (sourceWidth >= candidate * 0.88) {
      targetWidth = candidate;
      break;
    }
  }
  const targetHeight = targetWidth / 2;

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext('2d');
  context.fillStyle = '#0d0f12';
  context.fillRect(0, 0, targetWidth, targetHeight);

  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    bitmap,
    Math.round((targetWidth - drawWidth) / 2),
    Math.round((targetHeight - drawHeight) / 2),
    Math.round(drawWidth),
    Math.round(drawHeight),
  );

  const blob = await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY);
  bitmap.close?.();
  return { blob, width: targetWidth, height: targetHeight };
}

/**
 * Build a cover-cropped thumbnail for album and scene cards.
 * @param {Blob | HTMLImageElement} source
 * @returns {Promise<{ blob: Blob, width: number, height: number }>}
 */
export async function createThumbnail(source) {
  const bitmap = await decodeImage(source);
  const sourceWidth = bitmap.width || bitmap.naturalWidth;
  const sourceHeight = bitmap.height || bitmap.naturalHeight;
  if (!sourceWidth || !sourceHeight) throw new Error('图片尺寸无效');

  const canvas = document.createElement('canvas');
  canvas.width = THUMBNAIL_WIDTH;
  canvas.height = THUMBNAIL_WIDTH / 2;
  const context = canvas.getContext('2d');
  context.fillStyle = '#0d0f12';
  context.fillRect(0, 0, canvas.width, canvas.height);

  const scale = Math.max(canvas.width / sourceWidth, canvas.height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    bitmap,
    Math.round((canvas.width - drawWidth) / 2),
    Math.round((canvas.height - drawHeight) / 2),
    Math.round(drawWidth),
    Math.round(drawHeight),
  );

  const blob = await canvasToBlob(canvas, 'image/jpeg', THUMBNAIL_QUALITY);
  bitmap.close?.();
  return { blob, width: canvas.width, height: canvas.height };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {string} type
 * @param {number} quality
 * @returns {Promise<Blob>}
 */
function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('图片编码失败'));
      },
      type,
      quality,
    );
  });
}

/**
 * @param {string} url
 * @returns {Promise<Blob>}
 */
export async function blobFromUrl(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法读取图片内容');
  return await response.blob();
}
