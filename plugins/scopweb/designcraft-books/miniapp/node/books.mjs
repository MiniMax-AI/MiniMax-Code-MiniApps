// Servicio de dominio: registro de libros, creación y ordenación de libros, lectura de capítulos,
// numeración de capítulo de cada documento, actualización de la numeración interna y exportación
// a PDF.
// La exportación «Libro completo» usa book.exportPdf en un paso; si el libro supera el límite de
// ~170 MiB del CLI, lo exporta por capítulos (book.exportPdf con pages) y los une con Ghostscript.
// Con un preajuste exporta cada capítulo con file.exportPdf y une los PDF con Ghostscript. Todas las mutaciones pasan por aquí
// y se guardan en dataDir antes de responder.
// Crear, añadir, quitar y mover documentos solo reescribe el .dcbook (con copia previa en
// dataDir/backups); «Actualizar numeración» (book.paginate) reescribe además cada documento, así
// que exige confirmación y guarda antes una copia de todos ellos.
// Con la primera mutación que deja el libro pendiente de «Actualizar numeración» se guarda además
// una copia completa (libro y documentos) anterior a esos cambios: «Descartar renumeración» la
// restaura, tras guardar el estado actual, para volver al punto de partida sin aplicar nada.

import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { basename, dirname, extname, isAbsolute, join, normalize, parse, relative, resolve } from 'node:path';
import { launchApp, resolveAppPath } from './cli.mjs';

const BOOK_EXT = '.dcbook';
const DOC_EXT = '.designcraft';
const PDF_EXT = '.pdf';
const MAX_DOC_SCAN_RESULTS = 500;
const MAX_BOOK_NAME = 120;
const FORBIDDEN_NAME_CHARS = /[\\/:*?"<>|]/;
const MUTATION_TIMEOUT_MS = 5 * 60_000;
const NUMBERING_TIMEOUT_MS = 30 * 60_000;
const MAX_STRUCTURE_BACKUPS = 10;
const MAX_NUMBERING_BACKUPS = 2;
const MAX_CHAPTER_BACKUPS = 10;
// La copia anterior a los cambios pendientes solo hace falta mientras dura el lote: se guarda la
// última. Las copias del estado anterior a un descarte se conservan unas cuantas por seguridad.
const MAX_PENDING_BACKUPS = 1;
const MAX_DISCARD_BACKUPS = 3;
const SNAPSHOT_MANIFEST = 'manifest.json';
const MAX_CHAPTER_START = 99999;
const CHAPTER_SOURCES = ['automatic', 'sameAsPrevious', 'userDefined'];
const CHAPTER_SOURCE_LABELS = {
  automatic: 'Automático (uno más que el anterior)',
  sameAsPrevious: 'Igual que el anterior',
  userDefined: 'Número propio',
};
// Los estilos que acepta el CLI instalado (comprobado uno a uno contra 0.22.0): si se ofreciera
// uno que el motor no conoce, el guardado fallaría.
const CHAPTER_STYLES = [
  'arabic',
  'upperRoman',
  'lowerRoman',
  'upperLetters',
  'lowerLetters',
  'arabicLeadingZero',
  'arabicThreeDigits',
  'arabicFourDigits',
  'kanji',
];
// Al leer se admite además `symbols`, que una versión más nueva del motor sí acepta: un documento
// que lo use se muestra con su etiqueta en vez de aparecer como ilegible.
const CHAPTER_STYLES_READABLE = [...CHAPTER_STYLES, 'symbols'];
const CHAPTER_STYLE_LABELS = {
  arabic: '1, 2, 3',
  upperRoman: 'I, II, III',
  lowerRoman: 'i, ii, iii',
  upperLetters: 'A, B, C',
  lowerLetters: 'a, b, c',
  arabicLeadingZero: '01, 02, 03',
  arabicThreeDigits: '001, 002, 003',
  arabicFourDigits: '0001, 0002, 0003',
  kanji: '一, 二, 三',
};
const MAX_SCAN_RESULTS = 200;
const MAX_HISTORY = 20;
const MAX_WARNINGS_PER_CHAPTER = 20;
const MAX_WARNINGS_PER_JOB = 100;
const MAX_WARNING_LENGTH = 300;
const READ_TIMEOUT_MS = 120_000;
const EXPORT_TIMEOUT_MS = 90 * 60_000;
const CHAPTER_TIMEOUT_MS = 30 * 60_000;
const MERGE_TIMEOUT_MS = 60 * 60_000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const STANDARDS = ['none', 'x1a', 'x4', 'a2b'];
const FLATTENERS = ['', 'high', 'medium', 'low'];
const GHOSTSCRIPT_MISSING =
  'No se encuentra Ghostscript. Instálalo o indica su ruta con la variable GHOSTSCRIPT_BIN.';
const IMAGE_METHODS = { color: ['zip', 'jpeg'], gray: ['zip', 'jpeg'], mono: ['ccitt', 'zip', 'runlength'] };
// Ghostscript solo acepta nombres de codificador para estos filtros: /FlateDecode y
// /CCITTFaxDecode terminan en «rangecheck in .putdeviceprops».
const IMAGE_FILTERS = {
  zip: '/FlateEncode',
  jpeg: '/DCTEncode',
  ccitt: '/CCITTFaxEncode',
  runlength: '/RunLengthEncode',
};
const JPEG_QUALITY = { maxima: 100, alta: 90, media: 75, baja: 50, minima: 25 };
const QUALITY_LABEL = { maxima: 'máxima', alta: 'alta', media: 'media', baja: 'baja', minima: 'mínima' };
const METHOD_LABEL = { zip: 'ZIP', jpeg: 'JPEG', ccitt: 'CCITT G4', runlength: 'RunLength' };

const marks = (crop, bleed) => ({ crop, bleed, pageInfo: false, weight: 0.25, offset: 6 });
const presetOptions = (standard, compressImages, crop, bleed, flatten) => ({
  standard,
  compressImages,
  spreads: false,
  bleed: true,
  tagged: true,
  marks: marks(crop, bleed),
  flatten,
  range: '',
});

/** Preajustes con los mismos valores que el diálogo «Exportar PDF» de DesignCraft. */
export const EXPORT_PRESETS = [
  { id: 'desktop', label: 'Impresión de oficina', options: presetOptions('none', false, false, false, '') },
  { id: 'commercial', label: 'Impresión comercial', options: presetOptions('none', true, true, true, '') },
  { id: 'screen', label: 'Pantalla y correo', options: presetOptions('none', true, false, false, '') },
  { id: 'x1a', label: 'PDF/X-1a:2003', options: presetOptions('x1a', false, true, true, 'high') },
  { id: 'x4', label: 'PDF/X-4', options: presetOptions('x4', false, true, true, '') },
  { id: 'a2b', label: 'PDF/A-2b', options: presetOptions('a2b', false, false, false, '') },
];

export class DomainError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
  }
}

/**
 * @param {{ dataDir: string, cli: { start: Function, runProcess: Function }, logger?: any }} deps
 */
export function createBookService({ dataDir, cli, logger }) {
  const booksFile = join(dataDir, 'books.json');
  const jobsFile = join(dataDir, 'jobs.json');
  const workRoot = join(dataDir, 'tmp');
  const backupRoot = join(dataDir, 'backups');
  /** @type {any[]} */
  let books = [];
  /** @type {any[]} */
  let jobs = [];
  /** @type {{ job: any, handle: { cancel: () => void } | null, cancelled: boolean } | null} */
  let activeJob = null;
  let reserving = false;
  let writeQueue = Promise.resolve();
  let mutationChain = Promise.resolve();
  let ghostscriptCache = null;

  const persistBooks = () => enqueueWrite(booksFile, () => ({ version: 1, books }));
  const persistJobs = () => enqueueWrite(jobsFile, () => ({ version: 1, jobs }));

  function enqueueWrite(file, build) {
    writeQueue = writeQueue
      .then(async () => {
        const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
        await writeFile(temp, JSON.stringify(build(), null, 2), 'utf8');
        await rename(temp, file);
      })
      .catch((error) => {
        logger?.error('miniapp.state.persist_failed', { code: error?.code ?? 'unknown' });
      });
    return writeQueue;
  }

  async function init() {
    await mkdir(dataDir, { recursive: true });
    await mkdir(backupRoot, { recursive: true });
    // Los PDF de trabajo de una exportación interrumpida no se recuperan: se borran al arrancar.
    await rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
    const storedBooks = await readJsonFile(booksFile, logger);
    const storedJobs = await readJsonFile(jobsFile, logger);
    books = (Array.isArray(storedBooks?.books) ? storedBooks.books : []).filter(isBookEntry);
    jobs = (Array.isArray(storedJobs?.jobs) ? storedJobs.jobs : []).filter(isJobEntry).slice(0, MAX_HISTORY);
    let changed = false;
    for (const job of jobs) {
      if (job.status === 'running') {
        job.status = 'failed';
        job.error = 'La exportación se interrumpió al reiniciar el servicio.';
        job.finishedAt = new Date().toISOString();
        changed = true;
      }
    }
    if (changed) await persistJobs();
  }

  function listBooks() {
    return books.map((book) => publicBook(book));
  }

  function listJobs() {
    return jobs.map((job) => ({ ...job, warnings: Array.isArray(job.warnings) ? [...job.warnings] : [] }));
  }

  function findBook(id) {
    const book = books.find((entry) => entry.id === id);
    if (!book) throw new DomainError('not_found', 'Ese libro ya no está en la lista.', 404);
    return book;
  }

  async function addBook(rawPath) {
    const bookPath = cleanAbsolutePath(rawPath, BOOK_EXT, 'El libro');
    await assertFile(bookPath, 'No se encuentra ningún libro en esa ruta.');
    const detail = await readBook(bookPath);
    const now = new Date().toISOString();
    let book = books.find((entry) => entry.id === idFor(bookPath));
    if (!book) {
      book = {
        id: idFor(bookPath),
        path: bookPath,
        name: basename(bookPath, extname(bookPath)),
        addedAt: now,
      };
      books.push(book);
    }
    book.lastOpenedAt = now;
    book.lastKnown = summaryOf(detail);
    await persistBooks();
    return { book: publicBook(book), detail };
  }

  async function getBook(id) {
    const book = findBook(id);
    const detail = await readBook(book.path);
    book.lastOpenedAt = new Date().toISOString();
    book.lastKnown = summaryOf(detail);
    await persistBooks();
    return { book: publicBook(book), detail };
  }

  async function removeBook(id) {
    findBook(id);
    books = books.filter((entry) => entry.id !== id);
    await persistBooks();
  }

  // ── Creación y ordenación de libros ──────────────────────────────────────────────

  function assertIdle() {
    if (activeJob || reserving) {
      throw new DomainError('busy', 'Hay una exportación en curso. Espera a que termine o cancélala.', 409);
    }
  }

  /**
 * Número de capítulo que tendrá cada documento tras «Actualizar numeración», con la misma regla
 * que book.paginate: automático = uno más que el anterior; número propio = el del documento;
 * igual que el anterior = el del documento previo.
 *
 * Un documento cuyos ajustes no se han podido leer (`null`) no tiene número, pero se le supone uno
 * más (como si fuera automático) para que los siguientes se puedan mostrar; desde ahí los números
 * son orientativos (`estimated`).
 */
function resolveChapterNumbers(settings) {
  let chapter = 0;
  let estimated = false;
  return settings.map((entry) => {
    if (!entry) {
      chapter += 1;
      estimated = true;
      return { number: null, estimated: true };
    }
    if (entry.source === 'userDefined') chapter = Math.max(entry.number, 1);
    else if (entry.source === 'sameAsPrevious') chapter = Math.max(chapter, 1);
    else chapter += 1;
    return { number: chapter, estimated };
  });
}

const ROMAN_TABLE = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

function romanNumber(value) {
  if (value === 0) return '0';
  let rest = value;
  let out = '';
  for (const [amount, symbol] of ROMAN_TABLE) {
    while (rest >= amount) {
      out += symbol;
      rest -= amount;
    }
  }
  return out;
}

/** A, B, …, Z, AA, BB, … (las letras de InDesign repiten la letra). */
function lettersNumber(value) {
  if (value === 0) return '';
  const letter = String.fromCharCode(65 + ((value - 1) % 26));
  return letter.repeat(Math.floor((value - 1) / 26) + 1);
}

/** La etiqueta del número de capítulo en su estilo, como la escribe el motor. */
function formatChapterNumber(value, style) {
  const repeated =
    style === 'upperRoman' ||
    style === 'lowerRoman' ||
    style === 'upperLetters' ||
    style === 'lowerLetters' ||
    style === 'symbols';
  // Por encima de 3999 los estilos que repiten caracteres se escriben en cifras.
  if (repeated && value > 3999) return String(value);
  switch (style) {
    case 'upperRoman':
      return romanNumber(value);
    case 'lowerRoman':
      return romanNumber(value).toLowerCase();
    case 'upperLetters':
      return lettersNumber(value);
    case 'lowerLetters':
      return lettersNumber(value).toLowerCase();
    case 'symbols':
      return symbolsNumber(value);
    case 'kanji':
      return kanjiNumber(value);
    case 'arabicLeadingZero':
      return String(value).padStart(2, '0');
    case 'arabicThreeDigits':
      return String(value).padStart(3, '0');
    case 'arabicFourDigits':
      return String(value).padStart(4, '0');
    default:
      return String(value);
  }
}

const SYMBOLS = ['*', '†', '‡', '§', '¶', '‖'];
const KANJI_DIGITS = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** *, †, ‡, §, ¶, ‖ y luego repetidos (**, ††, …): las llamadas de nota al pie. */
function symbolsNumber(value) {
  const index = Math.max(value, 1) - 1;
  return SYMBOLS[index % SYMBOLS.length].repeat(Math.floor(index / SYMBOLS.length) + 1);
}

/** Cifras chinas dígito a dígito: 10 es 一〇 y 38 es 三八. */
function kanjiNumber(value) {
  return String(value).replace(/\d/g, (digit) => KANJI_DIGITS[Number(digit)]);
}

/** Las mutaciones van en serie: cada script del CLI reescribe el mismo .dcbook. */
  function withMutationLock(task) {
    const result = mutationChain.then(task);
    mutationChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Copia el .dcbook (y los documentos que se van a reescribir) en dataDir/backups. */
  async function createBackup(bookPath, kind, files = []) {
    const bookId = idFor(bookPath);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = join(backupRoot, bookId, `${kind}-${stamp}`);
    await mkdir(dir, { recursive: true });
    await copyFile(bookPath, join(dir, basename(bookPath)));
    for (let index = 0; index < files.length; index += 1) {
      const source = files[index];
      await copyFile(source, join(dir, storedName(index + 1, source)));
    }
    await pruneBackups(bookId, kind);
    return dir;
  }

  async function pruneBackups(bookId, kind) {
    const parent = join(backupRoot, bookId);
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
    const sets = entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${kind}-`))
      .map((entry) => entry.name)
      .sort();
    const keep =
      kind === 'numeracion'
        ? MAX_NUMBERING_BACKUPS
        : kind === 'capitulo'
          ? MAX_CHAPTER_BACKUPS
          : kind === 'pendiente'
            ? MAX_PENDING_BACKUPS
            : kind === 'descarte'
              ? MAX_DISCARD_BACKUPS
              : MAX_STRUCTURE_BACKUPS;
    for (const name of sets.slice(0, Math.max(0, sets.length - keep))) {
      await rm(join(parent, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Nombre con el que createBackup guarda cada documento dentro de la carpeta de la copia. */
  function storedName(position, filePath) {
    return `${String(position).padStart(3, '0')}-${basename(filePath)}`;
  }

  /**
   * Copia del libro y de todos sus documentos, con un manifiesto que dice de dónde salió cada
   * archivo para poder restaurarla. Los documentos que no existen no se copian.
   */
  async function createSnapshot(bookPath, kind) {
    const documented = await readBookDocuments(bookPath);
    const resolved = documented
      ? documented.map((entry) => resolveChapter(bookPath, entry))
      : (await readBook(bookPath)).chapters.map((chapter) => chapter.resolved);
    const files = [];
    for (const filePath of resolved) {
      if (files.some((entry) => samePath(entry, filePath))) continue;
      if (!(await pathExists(filePath))) continue;
      files.push(filePath);
    }
    const dir = await createBackup(bookPath, kind, files);
    const manifest = {
      version: 1,
      kind,
      createdAt: new Date().toISOString(),
      book: basename(bookPath),
      files: files.map((path, index) => ({ path, stored: storedName(index + 1, path) })),
    };
    await writeFile(join(dir, SNAPSHOT_MANIFEST), JSON.stringify(manifest, null, 2), 'utf8');
    return { dir, manifest };
  }

  /** El manifiesto de una copia, o null si no existe o no tiene la forma esperada. */
  async function readSnapshotManifest(dir) {
    if (typeof dir !== 'string' || !dir) return null;
    let parsed;
    try {
      parsed = JSON.parse(await readFile(join(dir, SNAPSHOT_MANIFEST), 'utf8'));
    } catch {
      return null;
    }
    const book = typeof parsed?.book === 'string' ? parsed.book : '';
    if (!book || basename(book) !== book) return null;
    if (!Array.isArray(parsed?.files)) return null;
    const files = [];
    for (const entry of parsed.files) {
      const path = typeof entry?.path === 'string' ? entry.path : '';
      const stored = typeof entry?.stored === 'string' ? entry.stored : '';
      if (!path || !isAbsolute(path) || CONTROL_CHARS.test(path)) return null;
      if (!stored || basename(stored) !== stored) return null;
      files.push({ path: normalize(path), stored });
    }
    return { book, files, createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null };
  }

  /**
   * Copia anterior a los cambios pendientes. Se crea con la primera mutación del lote y no se
   * sustituye por otra mientras el libro siga pendiente: una copia nueva recogería ya los cambios.
   * Devuelve null si el libro ya tenía copia (o si la que tenía ya no está y no se puede rehacer).
   */
  async function beginPending(book) {
    const current = book.pending;
    if (current && typeof current === 'object') {
      if (current.restorable === false) return null;
      if (await readSnapshotManifest(current.dir)) return null;
      book.pending = { ...current, restorable: false };
      await persistBooks();
      return null;
    }
    const { dir, manifest } = await createSnapshot(book.path, 'pendiente');
    return { dir, startedAt: manifest.createdAt, files: manifest.files.length };
  }

  /** Marca el libro como pendiente una vez que la mutación ha salido bien. */
  function markPending(book, pending) {
    if (!pending || book.pending) return;
    book.pending = pending;
  }

  /** El libro tal como lo ve el cliente: la copia pendiente sin su ruta interna. */
  function publicBook(book) {
    const { pending, ...rest } = book;
    return {
      ...rest,
      pending: pending && typeof pending === 'object'
        ? {
            startedAt: typeof pending.startedAt === 'string' ? pending.startedAt : null,
            files: Number.isInteger(pending.files) ? pending.files : 0,
            restorable: pending.restorable !== false,
          }
        : null,
    };
  }

  async function touchBook(book, detail) {
    book.lastOpenedAt = new Date().toISOString();
    book.lastKnown = summaryOf(detail);
    await persistBooks();
    return { book: publicBook(book), detail };
  }

  async function createBook({ dir, name } = {}) {
    return withMutationLock(async () => {
      assertIdle();
      const folder = cleanAbsolutePath(dir, null, 'La carpeta');
      let info;
      try {
        info = await stat(folder);
      } catch {
        throw new DomainError('not_found', 'No se encuentra esa carpeta.', 404);
      }
      if (!info.isDirectory()) throw new DomainError('bad_request', 'Esa ruta no es una carpeta.');
      const bookPath = join(folder, cleanBookName(name));
      if (await pathExists(bookPath)) {
        throw new DomainError('output_exists', 'Ya existe un libro con ese nombre en esa carpeta.', 409);
      }
      await cli.start(`book.new ${JSON.stringify({ path: bookPath })}`, { timeoutMs: MUTATION_TIMEOUT_MS }).promise;
      const detail = await readBook(bookPath);
      let book = books.find((entry) => entry.id === idFor(bookPath));
      if (!book) {
        book = {
          id: idFor(bookPath),
          path: bookPath,
          name: basename(bookPath, extname(bookPath)),
          addedAt: new Date().toISOString(),
        };
        books.push(book);
      }
      return touchBook(book, detail);
    });
  }

  async function runBookScript(book, lines) {
    const script = [`book.open ${JSON.stringify({ path: book.path })}`, ...lines, 'book.list {}'].join('\n');
    const { results } = await cli.start(script, { timeoutMs: MUTATION_TIMEOUT_MS }).promise;
    return parseBookList(results?.[lines.length + 1], book.path);
  }

  async function addDocument(bookId, { path, at, light } = {}) {
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const docPath = cleanAbsolutePath(path, DOC_EXT, 'El documento');
      await assertFile(docPath, 'No se encuentra ningún documento en esa ruta.');
      // Añadido ligero (lista del diálogo «Añadir documento»): solo escribe el .dcbook, sin
      // book.list, que abre todos los documentos del libro para recalcular sus páginas.
      const documented = light === true ? await readBookDocuments(book.path) : null;
      if (documented) {
        if (documented.some((entry) => samePath(resolveChapter(book.path, entry), docPath))) {
          throw new DomainError('duplicate', 'Ese documento ya está en el libro.', 409);
        }
        const index = indexParam(at, documented.length, 'La posición');
        const pending = await beginPending(book);
        const backupDir = await createBackup(book.path, 'estructura');
        const params = { path: docPath };
        if (index !== null) params.at = index;
        const script = [
          `book.open ${JSON.stringify({ path: book.path })}`,
          `book.add ${JSON.stringify(params)}`,
        ].join('\n');
        await cli.start(script, { timeoutMs: MUTATION_TIMEOUT_MS }).promise;
        markPending(book, pending);
        await persistBooks();
        return { ok: true, light: true, chaptersCount: documented.length + 1, backupDir };
      }
      const before = await readBook(book.path);
      if (before.chapters.some((chapter) => samePath(chapter.resolved, docPath))) {
        throw new DomainError('duplicate', 'Ese documento ya está en el libro.', 409);
      }
      const index = indexParam(at, before.chapters.length, 'La posición');
      const pending = await beginPending(book);
      const backupDir = await createBackup(book.path, 'estructura');
      const params = { path: docPath };
      if (index !== null) params.at = index;
      const detail = await runBookScript(book, [`book.add ${JSON.stringify(params)}`]);
      markPending(book, pending);
      return { ...(await touchBook(book, detail)), backupDir };
    });
  }

  async function removeDocument(bookId, { index } = {}) {
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const before = await readBook(book.path);
      const position = indexParam(index, before.chapters.length - 1, 'La posición');
      if (position === null) throw new DomainError('bad_request', 'Falta la posición del documento.');
      const pending = await beginPending(book);
      const backupDir = await createBackup(book.path, 'estructura');
      const detail = await runBookScript(book, [`book.remove ${JSON.stringify({ index: position })}`]);
      markPending(book, pending);
      return { ...(await touchBook(book, detail)), backupDir };
    });
  }

  async function moveDocument(bookId, { from, to } = {}) {
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const before = await readBook(book.path);
      const last = before.chapters.length - 1;
      const source = indexParam(from, last, 'La posición de origen');
      const target = indexParam(to, last, 'La posición de destino');
      if (source === null || target === null) {
        throw new DomainError('bad_request', 'Faltan las posiciones de origen y destino.');
      }
      if (source === target) return { ...(await touchBook(book, before)), backupDir: null };
      const moved = before.chapters[source];
      const desired = styleSourceAfterMove(before.styleSource, source, target);
      const pending = await beginPending(book);
      const backupDir = await createBackup(book.path, 'estructura');
      const lines = [
        `book.remove ${JSON.stringify({ index: source })}`,
        `book.add ${JSON.stringify({ path: moved.path, at: target })}`,
      ];
      // Quitar e insertar mueve el índice del origen de estilos: se restaura al documento que lo era.
      if (desired !== null) lines.push(`book.styleSource ${JSON.stringify({ index: desired })}`);
      const detail = await runBookScript(book, lines);
      markPending(book, pending);
      return { ...(await touchBook(book, detail)), backupDir };
    });
  }

  /**
   * Revincula la fila `index` a otro archivo: el libro deja de apuntar al documento que falta (o al
   * equivocado) y pasa a apuntar al nuevo, en la misma posición y conservando el origen de estilos.
   * Solo se reescribe el .dcbook; los documentos no se tocan y el libro no queda pendiente de
   * renumeración. Quitar y añadir no es atómico: si el CLI falla a medias, el libro se restaura
   * desde la copia que se acaba de guardar.
   */
  async function relinkDocument(bookId, { index, path } = {}) {
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const docPath = cleanAbsolutePath(path, DOC_EXT, 'El documento');
      await assertFile(docPath, 'No se encuentra ningún documento en esa ruta.');
      const before = await readBook(book.path);
      const position = indexParam(index, before.chapters.length - 1, 'La posición');
      if (position === null) throw new DomainError('bad_request', 'Falta la posición del documento.');
      const chapter = before.chapters[position];
      if (samePath(chapter.resolved, docPath)) {
        throw new DomainError('bad_request', 'Ese documento ya es el de esta fila.');
      }
      if (before.chapters.some((entry) => samePath(entry.resolved, docPath))) {
        throw new DomainError('duplicate', 'Ese documento ya está en el libro.', 409);
      }
      // Revincular solo corrige la ruta de una fila: ni el orden ni la numeración de los capítulos
      // cambian, así que no deja el libro pendiente de «Actualizar numeración» (y «Descartar
      // renumeración» no debe deshacer la fila recién revinculada).
      const backupDir = await createBackup(book.path, 'estructura');
      const lines = [
        `book.remove ${JSON.stringify({ index: position })}`,
        `book.add ${JSON.stringify({ path: docPath, at: position })}`,
      ];
      // Si la fila era el origen de estilos, quitarla lo borra: se vuelve a señalar.
      if (before.styleSource === position) lines.push(`book.styleSource ${JSON.stringify({ index: position })}`);
      try {
        const detail = await runBookScript(book, lines);
        return { ...(await touchBook(book, detail)), backupDir, previousPath: chapter.resolved };
      } catch (error) {
        await copyFile(join(backupDir, basename(book.path)), book.path).catch(() => undefined);
        throw error;
      }
    });
  }

  async function scanDocuments(bookId, rawDir) {
    const book = findBook(bookId);
    const dir = cleanAbsolutePath(rawDir, null, 'La carpeta');
    let info;
    try {
      info = await stat(dir);
    } catch {
      throw new DomainError('not_found', 'No se encuentra esa carpeta.', 404);
    }
    if (!info.isDirectory()) throw new DomainError('bad_request', 'Esa ruta no es una carpeta.');
    const documented = await readBookDocuments(book.path);
    const known = new Set(
      documented
        ? documented.map((entry) => pathKey(resolveChapter(book.path, entry)))
        : (await readBook(book.path)).chapters.map((chapter) => pathKey(chapter.resolved)),
    );
    const entries = await readdir(dir, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === DOC_EXT)
      .map((entry) => {
        const filePath = join(dir, entry.name);
        return {
          path: filePath,
          name: basename(entry.name, extname(entry.name)),
          inBook: known.has(pathKey(filePath)),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return { dir, files: files.slice(0, MAX_DOC_SCAN_RESULTS), truncated: files.length > MAX_DOC_SCAN_RESULTS };
  }

  /** Qué documentos reescribiría «Actualizar numeración» y cuáles lo impiden. */
  /**
   * Abre un documento del libro en la aplicación de escritorio de DesignCraft, como al hacer doble
   * clic en el archivo. La ruta sale siempre de la lista de documentos del libro: el cliente solo
   * indica la posición, nunca una ruta.
   */
  async function openDocument(bookId, index) {
    const book = findBook(bookId);
    const detail = await readBook(book.path);
    const chapter = detail.chapters[index];
    if (!chapter) throw new DomainError('not_found', 'Ese documento ya no está en el libro.', 404);
    const info = await stat(chapter.resolved).catch(() => null);
    if (!info?.isFile()) {
      throw new DomainError('not_found', `No se encuentra el archivo de «${chapter.name}».`, 404);
    }
    const app = resolveAppPath();
    if (!(await pathExists(app))) {
      throw new DomainError('app_not_found', 'No se encuentra la aplicación de DesignCraft.', 503);
    }
    await launchApp({ exe: app, args: [chapter.resolved] });
    logger?.info('miniapp.document.opened', { index });
    return { ok: true, path: chapter.resolved, name: chapter.name };
  }

  async function numberingPreview(bookId) {
    const book = findBook(bookId);
    const detail = await readBook(book.path);
    const files = [];
    const blocked = [];
    for (const chapter of detail.chapters) {
      const native = extname(chapter.resolved).toLowerCase() === DOC_EXT;
      const exists = await pathExists(chapter.resolved);
      const entry = {
        index: chapter.index,
        name: chapter.name,
        path: chapter.resolved,
        pages: chapter.pages,
        outside: chapter.outside,
        native,
        exists,
      };
      files.push(entry);
      if (!exists) blocked.push({ ...entry, reason: 'missing' });
      else if (!native) blocked.push({ ...entry, reason: 'imported' });
    }
    return {
      bookId: book.id,
      bookName: book.name,
      files,
      blocked,
      chaptersCount: files.length,
      pagesTotal: detail.pagesTotal,
      canUpdate: files.length > 0 && blocked.length === 0,
    };
  }

  async function updateNumbering(bookId, { confirm } = {}) {
    if (confirm !== true) {
      throw new DomainError('confirm_required', 'Confirma antes de reescribir la numeración de los documentos.', 400);
    }
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const preview = await numberingPreview(bookId);
      if (preview.files.length === 0) {
        throw new DomainError('bad_request', 'El libro no tiene documentos que numerar.');
      }
      if (preview.blocked.length > 0) {
        const names = preview.blocked.map((entry) => entry.name).join(', ');
        throw new DomainError('blocked', `No se puede actualizar la numeración con estos documentos: ${names}.`, 409);
      }
      const backupDir = await createBackup(
        book.path,
        'numeracion',
        preview.files.map((entry) => entry.path),
      );
      const script = [
        `book.open ${JSON.stringify({ path: book.path })}`,
        'book.paginate {}',
        'book.list {}',
      ].join('\n');
      const { results } = await cli.start(script, { timeoutMs: NUMBERING_TIMEOUT_MS }).promise;
      const paginated = results?.[1];
      const detail = parseBookList(results?.[2], book.path);
      // Los números ya están escritos en los documentos: el libro deja de tener cambios pendientes.
      delete book.pending;
      return {
        ...(await touchBook(book, detail)),
        pages: toCount(paginated?.pages),
        chapters: Array.isArray(paginated?.chapters) ? paginated.chapters.map(String) : [],
        backupDir,
      };
    });
  }

  /**
   * Descarta los cambios pendientes de numeración sin aplicarlos: restaura el libro y sus
   * documentos tal como estaban antes del primer cambio del lote. Antes de restaurar se guarda una
   * copia del estado actual, así que nada se pierde. El libro vuelve a apuntar a los documentos
   * que tenía (los añadidos dejan de estar en el libro y los quitados vuelven; ningún archivo se
   * borra).
   */
  async function discardPendingNumbering(bookId, { confirm } = {}) {
    if (confirm !== true) {
      throw new DomainError('confirm_required', 'Confirma antes de descartar los cambios pendientes.', 400);
    }
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const pending = book.pending;
      if (!pending || typeof pending !== 'object' || typeof pending.dir !== 'string') {
        throw new DomainError('nothing_pending', 'Este libro no tiene cambios de numeración pendientes.', 409);
      }
      const manifest = await readSnapshotManifest(pending.dir);
      if (!manifest) {
        throw new DomainError(
          'snapshot_missing',
          'La copia anterior a los cambios pendientes ya no está, así que no se puede descartar.',
          409,
        );
      }
      const safety = await createSnapshot(book.path, 'descarte');
      try {
        // Primero los documentos y al final el libro: si algo falla, el .dcbook sigue apuntando a
        // archivos que existen.
        for (const file of manifest.files) {
          await copyFile(join(pending.dir, file.stored), file.path);
        }
        await copyFile(join(pending.dir, manifest.book), book.path);
      } catch (error) {
        logger?.error('miniapp.numbering.discard_failed', { code: error?.code ?? 'unknown' });
        throw new DomainError(
          'restore_failed',
          `No se ha podido restaurar la copia. El estado actual está guardado en ${safety.dir}.`,
          500,
        );
      }
      delete book.pending;
      const detail = await readBook(book.path);
      return {
        ...(await touchBook(book, detail)),
        restored: manifest.files.length + 1,
        startedAt: typeof pending.startedAt === 'string' ? pending.startedAt : null,
        safetyDir: safety.dir,
      };
    });
  }

  // ── Numeración de capítulo de cada documento ────────────────────────────────────

  /**
   * Ajustes de numeración de capítulo de cada documento (layout.chapterNumbering), leídos
   * abriendo cada documento sin guardarlo. Un documento que no se puede abrir detiene el script:
   * se conserva lo leído, ese documento queda sin datos y la lectura continúa con el resto.
   */
  // ── Numeración de página (secciones) de cada documento ───────────────────────────
  // El CLI no tiene ningún comando para LEER las secciones (layout.section y
  // layout.numberingOptions solo las escriben), así que se leen del propio .designcraft:
  // es un ZIP con `document.json` (o, en el formato antiguo, un único JSON). Esta lectura es
  // informativa: si falla, el documento se queda sin datos de página y el resto sigue igual.

  const MAX_DOCUMENT_JSON_BYTES = 64 * 1024 * 1024;
  const MAX_SECTIONS = 200;

  /** Lee exactamente `length` bytes desde `position` (una lectura corta no se da por buena). */
  async function readExactly(handle, length, position) {
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
      if (bytesRead <= 0) throw new Error('lectura incompleta');
      filled += bytesRead;
    }
    return buffer;
  }

  /** El `document.json` de un .designcraft, o null si no se puede leer. */
  async function readDocumentJson(filePath) {
    let handle;
    try {
      handle = await open(filePath, 'r');
      const { size } = await handle.stat();
      if (size < 22) return null;
      // El directorio central está al final: se lee solo la cola del fichero.
      const tailLength = Math.min(size, 65557);
      const tail = await readExactly(handle, tailLength, size - tailLength);
      const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      if (eocd < 0) {
        // Formato antiguo: el fichero entero es un JSON.
        if (size > MAX_DOCUMENT_JSON_BYTES) return null;
        return JSON.parse((await readExactly(handle, size, 0)).toString('utf8'));
      }
      const entries = tail.readUInt16LE(eocd + 10);
      const directorySize = tail.readUInt32LE(eocd + 12);
      const directoryOffset = tail.readUInt32LE(eocd + 16);
      // ZIP64: no se soporta; el documento se queda sin datos de página.
      if (entries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) return null;
      if (directorySize > MAX_DOCUMENT_JSON_BYTES) return null;
      const directory = await readExactly(handle, directorySize, directoryOffset);
      let cursor = 0;
      for (let index = 0; index < entries; index += 1) {
        if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== 0x02014b50) return null;
        const method = directory.readUInt16LE(cursor + 10);
        const compressed = directory.readUInt32LE(cursor + 20);
        const uncompressed = directory.readUInt32LE(cursor + 24);
        const nameLength = directory.readUInt16LE(cursor + 28);
        const extraLength = directory.readUInt16LE(cursor + 30);
        const commentLength = directory.readUInt16LE(cursor + 32);
        const localOffset = directory.readUInt32LE(cursor + 42);
        const name = directory.toString('utf8', cursor + 46, cursor + 46 + nameLength);
        cursor += 46 + nameLength + extraLength + commentLength;
        if (name !== 'document.json') continue;
        if (uncompressed > MAX_DOCUMENT_JSON_BYTES || compressed === 0xffffffff || localOffset === 0xffffffff) {
          return null;
        }
        const header = await readExactly(handle, 30, localOffset);
        if (header.readUInt32LE(0) !== 0x04034b50) return null;
        const dataStart = localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const data = await readExactly(handle, compressed, dataStart);
        const text =
          method === 0
            ? data.toString('utf8')
            : method === 8
              ? inflateRawSync(data, { maxOutputLength: MAX_DOCUMENT_JSON_BYTES }).toString('utf8')
              : null;
        return text === null ? null : JSON.parse(text);
      }
      return null;
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /**
   * Las secciones de numeración de página de un documento, en orden de página.
   * `page` es la página del documento (1-based) donde empieza la sección; `startNumber` es el
   * número de página con el que arranca, o null si continúa la numeración anterior.
   */
  async function readPageSections(filePath) {
    const json = await readDocumentJson(filePath);
    const list = Array.isArray(json?.sections) ? json.sections : null;
    if (!list) return null;
    const sections = [];
    for (const entry of list.slice(0, MAX_SECTIONS)) {
      if (!entry || typeof entry !== 'object') continue;
      if (!Number.isInteger(entry.start) || entry.start < 0) continue;
      sections.push({
        page: entry.start + 1,
        startNumber: Number.isInteger(entry.startNumber) ? entry.startNumber : null,
        style: typeof entry.style === 'string' ? entry.style : null,
        prefix: typeof entry.prefix === 'string' ? entry.prefix : '',
        marker: typeof entry.marker === 'string' ? entry.marker : '',
        includePrefix: entry.includePrefix === true,
      });
    }
    sections.sort((a, b) => a.page - b.page);
    return sections;
  }

  async function readChapterSettings(book, chapters) {
    const settings = new Array(chapters.length).fill(null);
    // Un documento que no existe no se intenta abrir: en un libro antiguo con todos los nombres
    // cambiados, abrirlo uno a uno sería un proceso del CLI por documento.
    const exists = await Promise.all(chapters.map((chapter) => pathExists(chapter.resolved)));
    // La numeración de página se lee del fichero, sin el CLI: un documento que no se deja leer se
    // queda sin datos de página, pero su numeración de capítulo se intenta igual.
    const sections = await Promise.all(
      chapters.map((chapter, position) => (exists[position] ? readPageSections(chapter.resolved) : null)),
    );
    let pending = chapters
      .map((chapter, position) => ({ chapter, position }))
      .filter((entry) => exists[entry.position]);
    // Cada intento descarta al menos un documento (el que ha fallado), así que hay un tope natural.
    for (let attempt = 0; attempt < chapters.length && pending.length > 0; attempt += 1) {
      const lines = [`book.open ${JSON.stringify({ path: book.path })}`];
      for (const { chapter } of pending) {
        lines.push(`file.open ${JSON.stringify({ path: chapter.resolved })}`);
        lines.push('layout.chapterNumbering {}');
        lines.push('file.close {}');
      }
      let results = [];
      let failedIndex = null;
      try {
        ({ results } = await cli.start(lines.join('\n'), { timeoutMs: READ_TIMEOUT_MS }).promise);
      } catch (error) {
        if (error?.code !== 'cli_failed' || !Array.isArray(error.results)) throw error;
        results = error.results;
        failedIndex = error.failedIndex;
      }
      pending.forEach(({ position }, index) => {
        const value = results?.[index * 3 + 2];
        if (!value || typeof value !== 'object') return;
        const source = CHAPTER_SOURCES.includes(value.source) ? value.source : null;
        const style = CHAPTER_STYLES_READABLE.includes(value.style) ? value.style : null;
        if (!source || !style) return;
        settings[position] = { source, style, number: Math.max(1, toCount(value.chapterNumber)) };
      });
      if (failedIndex === null) break;
      // La línea que ha fallado (file.open, la lectura o el cierre) pertenece a un documento: se
      // deja sin datos y se reintenta solo con los que vienen detrás.
      const failed = Math.floor((failedIndex - 1) / 3);
      if (!Number.isInteger(failed) || failed < 0 || failed >= pending.length) break;
      pending = pending.slice(failed + 1);
    }
    return { settings, sections };
  }

  /**
   * @param {boolean} context false si solo se ha leído un documento: el número de un capítulo
   * automático o igual que el anterior depende de los documentos anteriores y no se puede dar.
   * @param {Array|null} pageSections secciones de numeración de página de cada documento.
   */
  function describeChapters(detail, settings, context = true, pageSections = null) {
    const resolved = context
      ? resolveChapterNumbers(settings)
      : settings.map((entry) => ({
          number: entry?.source === 'userDefined' ? Math.max(entry.number, 1) : null,
          estimated: false,
        }));
    return detail.chapters.map((chapter, index) => {
      const entry = settings[index];
      const number = resolved[index].number;
      return {
        index,
        name: chapter.name,
        path: chapter.resolved,
        readable: Boolean(entry),
        source: entry?.source ?? null,
        style: entry?.style ?? null,
        number: entry?.number ?? null,
        start: entry?.source === 'userDefined' ? entry.number : null,
        resolvedNumber: number,
        resolvedLabel: number === null ? null : formatChapterNumber(number, entry.style),
        estimated: resolved[index].estimated,
        sections: Array.isArray(pageSections?.[index]) ? pageSections[index] : null,
      };
    });
  }

  /** La numeración de capítulo de todos los documentos, o de uno solo (`index`). */
  async function chapterNumbering(bookId, index = null) {
    const book = findBook(bookId);
    // La numeración de capítulo solo necesita la lista de documentos, no sus páginas: se lee del
    // .dcbook sin book.list (que abriría todos los documentos) y se recurre al CLI si no se puede.
    const documented = await readBookDocuments(book.path);
    const detail = documented ? chaptersFromDocuments(book.path, documented) : await readBook(book.path);
    const position = index === null ? null : indexParam(index, detail.chapters.length - 1, 'La posición');
    if (index !== null && position === null) {
      throw new DomainError('bad_request', 'Falta la posición del documento.');
    }
    const chapters = position === null ? detail.chapters : [detail.chapters[position]];
    const { settings, sections } = await readChapterSettings(book, chapters);
    const described = describeChapters(
      position === null ? detail : { ...detail, chapters },
      settings,
      position === null,
      sections,
    );
    return { bookId: book.id, chapters: described };
  }

  async function setChapterNumbering(bookId, { index, source, start, style, confirm } = {}) {
    if (confirm !== true) {
      throw new DomainError('confirm_required', 'Confirma antes de guardar la numeración del documento.', 400);
    }
    return withMutationLock(async () => {
      assertIdle();
      const book = findBook(bookId);
      const before = await readBook(book.path);
      const position = indexParam(index, before.chapters.length - 1, 'La posición');
      if (position === null) throw new DomainError('bad_request', 'Falta la posición del documento.');
      const chapter = before.chapters[position];
      if (!(await pathExists(chapter.resolved))) {
        throw new DomainError('not_found', `No se encuentra el documento ${chapter.name}.`, 404);
      }
      if (extname(chapter.resolved).toLowerCase() !== DOC_EXT) {
        throw new DomainError('blocked', `${chapter.name} no es un documento nativo .designcraft.`, 409);
      }
      if (!CHAPTER_SOURCES.includes(source)) {
        throw new DomainError('bad_request', 'El origen de la numeración no es válido.');
      }
      const params = { source };
      if (source === 'userDefined') {
        const value = typeof start === 'number' ? start : Number(start);
        if (!Number.isInteger(value) || value < 1 || value > MAX_CHAPTER_START) {
          throw new DomainError('bad_request', `El número de inicio debe estar entre 1 y ${MAX_CHAPTER_START}.`);
        }
        params.start = value;
      }
      if (style !== undefined && style !== null && style !== '') {
        if (!CHAPTER_STYLES.includes(style)) {
          throw new DomainError('bad_request', 'El estilo de numeración no es válido.');
        }
        params.style = style;
      }
      const pending = await beginPending(book);
      const backupDir = await createBackup(book.path, 'capitulo', [chapter.resolved]);
      const script = [
        `book.open ${JSON.stringify({ path: book.path })}`,
        `file.open ${JSON.stringify({ path: chapter.resolved })}`,
        `layout.chapterNumbering ${JSON.stringify(params)}`,
        'file.save {}',
        'file.close {}',
        'book.list {}',
      ].join('\n');
      const { results } = await cli.start(script, { timeoutMs: MUTATION_TIMEOUT_MS }).promise;
      const applied = results?.[2];
      const detail = parseBookList(results?.[5], book.path);
      markPending(book, pending);
      return {
        ...(await touchBook(book, detail)),
        chapter: {
          index: position,
          name: chapter.name,
          path: chapter.resolved,
          source: CHAPTER_SOURCES.includes(applied?.source) ? applied.source : source,
          style: CHAPTER_STYLES.includes(applied?.style) ? applied.style : (params.style ?? null),
          number: Math.max(1, toCount(applied?.chapterNumber)),
          label: typeof applied?.label === 'string' ? applied.label : null,
        },
        backupDir,
      };
    });
  }

  async function scanFolder(rawDir) {
    const dir = cleanAbsolutePath(rawDir, null, 'La carpeta');
    let info;
    try {
      info = await stat(dir);
    } catch {
      throw new DomainError('not_found', 'No se encuentra esa carpeta.', 404);
    }
    if (!info.isDirectory()) throw new DomainError('bad_request', 'Esa ruta no es una carpeta.');
    const entries = await readdir(dir, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === BOOK_EXT)
      .map((entry) => {
        const filePath = join(dir, entry.name);
        return {
          path: filePath,
          name: basename(entry.name, extname(entry.name)),
          registered: books.some((book) => book.id === idFor(filePath)),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return { dir, files: files.slice(0, MAX_SCAN_RESULTS), truncated: files.length > MAX_SCAN_RESULTS };
  }

  function defaultOutputPath(bookPath) {
    return join(dirname(bookPath), `${basename(bookPath, extname(bookPath))}${PDF_EXT}`);
  }

  async function ghostscriptAvailable() {
    const now = Date.now();
    if (ghostscriptCache && now - ghostscriptCache.at < 60_000) return ghostscriptCache.value;
    const value = await ghostscriptWorks();
    ghostscriptCache = { at: now, value };
    return value;
  }

  async function ghostscriptWorks() {
    try {
      const { code } = await cli.runProcess(await resolveGhostscript(), ['--version'], {
        timeoutMs: 30_000,
        notFound: GHOSTSCRIPT_MISSING,
      }).promise;
      return code === 0;
    } catch {
      return false;
    }
  }

  async function startExport(bookId, { outputPath, overwrite, preset, options } = {}) {
    const book = findBook(bookId);
    if (activeJob || reserving) {
      throw new DomainError('busy', 'Ya hay una exportación en curso. Espera a que termine o cancélala.', 409);
    }
    const presetId = typeof preset === 'string' && preset ? preset : 'book';
    const known = EXPORT_PRESETS.find((entry) => entry.id === presetId);
    if (presetId !== 'book' && presetId !== 'custom' && !known) {
      throw new DomainError('bad_request', 'Ese preajuste no existe.');
    }
    const plan = presetId === 'book' ? null : resolveOptions(known ? known.options : options);
    // La compresión de imágenes es independiente del preajuste: se aplica si la pide la página.
    const compression = resolveCompression(options && typeof options === 'object' ? options.compression : null);
    reserving = true;
    try {
      if ((plan || compression) && !(await ghostscriptWorks())) {
        throw new DomainError('ghostscript_missing', GHOSTSCRIPT_MISSING, 503);
      }
      // El intervalo se valida contra las páginas reales del libro antes de crear el trabajo.
      const prepared = plan ? await prepareChapters(book, plan) : null;
      return await beginExport(book, { outputPath, overwrite, presetId, plan, prepared, compression });
    } finally {
      reserving = false;
    }
  }

  async function prepareChapters(book, plan) {
    const detail = await readBook(book.path);
    return { detail, selected: parsePageRange(plan.range, detail.pagesTotal) };
  }

  async function beginExport(book, { outputPath, overwrite, presetId, plan, prepared, compression }) {
    const target = outputPath === undefined || outputPath === null || outputPath === ''
      ? defaultOutputPath(book.path)
      : cleanAbsolutePath(outputPath, PDF_EXT, 'El archivo de salida');
    if (target.toLowerCase() === normalize(book.path).toLowerCase()) {
      throw new DomainError('bad_request', 'El archivo de salida no puede ser el propio libro.');
    }
    let dirInfo;
    try {
      dirInfo = await stat(dirname(target));
    } catch {
      throw new DomainError('bad_request', 'La carpeta de destino no existe.');
    }
    if (!dirInfo.isDirectory()) throw new DomainError('bad_request', 'La carpeta de destino no existe.');
    const existed = await pathExists(target);
    if (existed && overwrite !== true) {
      throw new DomainError('output_exists', 'Ya existe un archivo con ese nombre.', 409);
    }

    const job = {
      id: randomBytes(8).toString('hex'),
      bookId: book.id,
      bookName: book.name,
      bookPath: book.path,
      outputPath: target,
      preset: presetId,
      presetLabel:
        presetId === 'book'
          ? 'Libro completo'
          : EXPORT_PRESETS.find((entry) => entry.id === presetId)?.label ?? 'Personalizado',
      compression: compression ? { ...compression } : null,
      compressionLabel: compressionLabel(compression),
      phase: plan ? 'chapters' : 'book',
      chaptersDone: 0,
      chaptersTotal: null,
      pagesSoFar: 0,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      bytes: null,
      pages: null,
      error: null,
      warnings: [],
      warningsTruncated: false,
    };
    jobs.unshift(job);
    jobs = jobs.slice(0, MAX_HISTORY);
    await persistJobs();

    activeJob = { job, handle: null, cancelled: false };
    const work = plan
      ? exportWithOptions(job, book, target, plan, prepared, existed, compression)
      : exportWholeBook(job, book, target, compression, existed);
    work
      .then((result) => {
        job.status = 'done';
        job.pages = result.pages;
        job.bytes = result.bytes;
        if (result.outputPath) job.outputPath = result.outputPath;
      })
      .catch((error) => {
        job.status = error?.code === 'cancelled' ? 'cancelled' : 'failed';
        job.error =
          error?.code === 'cancelled'
            ? 'Exportación cancelada.'
            : error?.message || 'La exportación ha fallado.';
      })
      .finally(() => {
        job.finishedAt = new Date().toISOString();
        job.phase = 'finished';
        activeJob = null;
        void persistJobs();
      });
    return { ...job, warnings: [] };
  }

  async function exportWholeBook(job, book, target, compression, existed) {
    if (compression) return exportWholeBookCompressed(job, book, target, compression, existed);
    const script = [
      `book.open ${JSON.stringify({ path: book.path })}`,
      `book.exportPdf ${JSON.stringify({ path: target })}`,
    ].join('\n');
    try {
      const handle = cli.start(script, { timeoutMs: EXPORT_TIMEOUT_MS });
      activeJob.handle = handle;
      const result = await handle.promise;
      const exported = result?.results?.[1];
      if (!exported || typeof exported !== 'object') {
        throw new DomainError('cli_unexpected', 'El CLI no devolvió el resultado de la exportación.', 502);
      }
      return {
        pages: Number.isFinite(exported.pages) ? exported.pages : null,
        bytes: Number.isFinite(exported.bytes) ? exported.bytes : null,
        outputPath: typeof exported.path === 'string' ? exported.path : target,
      };
    } catch (error) {
      if (!isBookTooLargeError(error)) throw error;
      return exportWholeBookInParts(job, book, target, null, existed);
    }
  }

  /** Libro completo con compresión: se exporta a la carpeta de trabajo y Ghostscript lo reescribe. */
  async function exportWholeBookCompressed(job, book, target, compression, existed) {
    const workDir = join(workRoot, `job-${job.id}`);
    await mkdir(workDir, { recursive: true });
    const sourcePath = join(workDir, 'libro.pdf');
    try {
      const script = [
        `book.open ${JSON.stringify({ path: book.path })}`,
        `book.exportPdf ${JSON.stringify({ path: sourcePath })}`,
      ].join('\n');
      let exported;
      try {
        const handle = cli.start(script, { timeoutMs: EXPORT_TIMEOUT_MS });
        activeJob.handle = handle;
        const { results } = await handle.promise;
        exported = results?.[1];
        if (!exported || typeof exported !== 'object') {
          throw new DomainError('cli_unexpected', 'El CLI no devolvió el resultado de la exportación.', 502);
        }
      } catch (error) {
        if (!isBookTooLargeError(error)) throw error;
        return await exportWholeBookInParts(job, book, target, compression, existed);
      }
      job.phase = 'compressing';
      await persistJobs();
      const mergedPath = join(workDir, 'comprimido.pdf');
      const gsHandle = cli.runProcess(
        await resolveGhostscript(),
        ghostscriptArgs(mergedPath, [sourcePath], compression),
        { timeoutMs: MERGE_TIMEOUT_MS, notFound: GHOSTSCRIPT_MISSING },
      );
      activeJob.handle = gsHandle;
      const merge = await gsHandle.promise;
      if (merge.code !== 0) {
        logger?.warn('miniapp.compress.failed', { code: merge.code ?? null });
        throw new DomainError(
          'merge_failed',
          `Ghostscript no ha podido comprimir el PDF (código ${merge.code ?? 'desconocido'}).`,
          502,
        );
      }
      const info = await stat(mergedPath);
      if (!info.size) throw new DomainError('merge_failed', 'Ghostscript ha generado un PDF vacío.', 502);
      await moveIntoPlace(mergedPath, target, existed);
      return {
        pages: Number.isFinite(exported.pages) ? exported.pages : null,
        bytes: info.size,
        outputPath: target,
      };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * «Libro completo» troceado: el CLI no exporta de una vez un libro cuyos capítulos suman más de
   * ~170 MiB de PDF, así que cada capítulo se exporta aparte con `book.exportPdf` y su intervalo
   * de páginas (conserva los ajustes y la numeración del libro) y Ghostscript une los trozos.
   * Si un capítulo por sí solo sigue superando el límite, se parte por la mitad y se reintenta.
   */
  async function exportWholeBookInParts(job, book, target, compression, existed) {
    const workDir = join(workRoot, `job-${job.id}`);
    await mkdir(workDir, { recursive: true });
    try {
      const detail = await readBook(book.path);
      const chapters = detail.chapters.filter((chapter) => chapter.pages > 0);
      if (chapters.length === 0) {
        throw new DomainError('bad_request', 'El libro no tiene ninguna página que exportar.');
      }
      job.phase = 'chapters';
      job.chaptersTotal = chapters.length;
      job.chaptersDone = 0;
      job.pagesSoFar = 0;
      await persistJobs();

      /** Trozo pendiente de exportar; `remaining` cuenta los trozos que faltan de su capítulo. */
      const pending = [];
      for (const chapter of chapters) {
        const from = Math.max(1, chapter.firstPage);
        pending.push({
          chapterIndex: chapter.index,
          name: chapter.name,
          from,
          to: from + chapter.pages - 1,
        });
      }
      const remaining = new Map(chapters.map((chapter) => [chapter.index, 1]));
      const parts = [];
      let pages = 0;
      let sequence = 0;
      while (pending.length > 0) {
        if (activeJob?.cancelled) throw new CancelledError();
        const part = pending.shift();
        sequence += 1;
        const partPath = join(workDir, `parte-${String(sequence).padStart(3, '0')}.pdf`);
        const script = [
          `book.open ${JSON.stringify({ path: book.path })}`,
          `book.exportPdf ${JSON.stringify({ path: partPath, pages: `${part.from}-${part.to}` })}`,
        ].join('\n');
        let exported;
        try {
          const handle = cli.start(script, { timeoutMs: EXPORT_TIMEOUT_MS });
          activeJob.handle = handle;
          const { results } = await handle.promise;
          exported = results?.[1];
          if (!exported || !Number.isFinite(exported.pages)) {
            throw new DomainError('cli_unexpected', `El CLI no devolvió el resultado de «${part.name}».`, 502);
          }
        } catch (error) {
          if (!isBookTooLargeError(error) || part.to <= part.from) throw error;
          const middle = Math.floor((part.from + part.to) / 2);
          pending.unshift(
            { ...part, from: middle + 1, to: part.to },
            { ...part, from: part.from, to: middle },
          );
          remaining.set(part.chapterIndex, (remaining.get(part.chapterIndex) ?? 1) + 1);
          continue;
        }
        parts.push(partPath);
        pages += exported.pages;
        addWarnings(job, part.name, exported.warnings);
        const left = (remaining.get(part.chapterIndex) ?? 1) - 1;
        remaining.set(part.chapterIndex, left);
        if (left === 0) job.chaptersDone += 1;
        job.pagesSoFar = pages;
        await persistJobs();
      }

      job.phase = 'merging';
      await persistJobs();
      const mergedPath = join(workDir, 'unido.pdf');
      const handle = cli.runProcess(
        await resolveGhostscript(),
        ghostscriptArgs(mergedPath, parts, compression),
        { timeoutMs: MERGE_TIMEOUT_MS, notFound: GHOSTSCRIPT_MISSING },
      );
      activeJob.handle = handle;
      const merge = await handle.promise;
      if (merge.code !== 0) {
        logger?.warn('miniapp.merge.failed', { code: merge.code ?? null });
        throw new DomainError('merge_failed', 'Ghostscript no ha podido unir los capítulos.', 502);
      }
      const info = await stat(mergedPath);
      if (!info.size) throw new DomainError('merge_failed', 'Ghostscript ha generado un PDF vacío.', 502);
      await moveIntoPlace(mergedPath, target, existed);
      return { pages, bytes: info.size };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function moveIntoPlace(from, target, existed) {
    try {
      if (sameRoot(from, target)) {
        await rename(from, target);
      } else {
        await copyFile(from, target);
      }
    } catch (error) {
      if (!existed) await rm(target, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function exportWithOptions(job, book, target, plan, prepared, existed, compression) {
    const { detail, selected } = prepared;
    const workDir = join(workRoot, `job-${job.id}`);
    await mkdir(workDir, { recursive: true });
    job.chaptersTotal = detail.chapters.length;
    const parts = [];
    let pages = 0;
    try {
      for (let index = 0; index < detail.chapters.length; index += 1) {
        if (activeJob?.cancelled) throw new CancelledError();
        const chapter = detail.chapters[index];
        let pagesParam;
        if (selected) {
          pagesParam = [];
          for (let offset = 0; offset < chapter.pages; offset += 1) {
            if (selected.has(chapter.firstPage + offset)) pagesParam.push(offset + 1);
          }
          if (pagesParam.length === 0) continue;
        }
        const partPath = join(workDir, `cap-${String(index + 1).padStart(3, '0')}.pdf`);
        const params = {
          path: partPath,
          standard: plan.standard,
          compressImages: plan.compressImages,
          spreads: plan.spreads,
          bleed: plan.bleed,
          tagged: plan.tagged,
          marks: plan.marks,
          flatten: plan.flatten === '' ? false : plan.flatten,
        };
        if (pagesParam) params.pages = pagesParam;
        const script = [
          `file.open ${JSON.stringify({ path: resolveChapter(book.path, chapter.path) })}`,
          `file.exportPdf ${JSON.stringify(params)}`,
        ].join('\n');
        const handle = cli.start(script, { timeoutMs: CHAPTER_TIMEOUT_MS });
        activeJob.handle = handle;
        const { results } = await handle.promise;
        const exported = results?.[1];
        if (!exported || !Number.isFinite(exported.pages)) {
          throw new DomainError('cli_unexpected', `El CLI no devolvió el resultado del capítulo ${chapter.name}.`, 502);
        }
        parts.push(partPath);
        pages += exported.pages;
        addWarnings(job, chapter.name, exported.warnings);
        job.chaptersDone = index + 1;
        job.pagesSoFar = pages;
        await persistJobs();
      }
      if (parts.length === 0) {
        throw new DomainError(
          'bad_request',
          selected
            ? 'El intervalo indicado no incluye ninguna página del libro.'
            : 'El libro no tiene ninguna página que exportar.',
        );
      }

      job.phase = 'merging';
      await persistJobs();
      const mergedPath = join(workDir, 'unido.pdf');
      const handle = cli.runProcess(
        await resolveGhostscript(),
        ghostscriptArgs(mergedPath, parts, compression),
        { timeoutMs: MERGE_TIMEOUT_MS, notFound: GHOSTSCRIPT_MISSING },
      );
      activeJob.handle = handle;
      const merge = await handle.promise;
      if (merge.code !== 0) {
        logger?.warn('miniapp.merge.failed', { code: merge.code ?? null });
        throw new DomainError('merge_failed', 'Ghostscript no ha podido unir los capítulos.', 502);
      }
      const info = await stat(mergedPath);
      if (!info.size) throw new DomainError('merge_failed', 'Ghostscript ha generado un PDF vacío.', 502);
      await moveIntoPlace(mergedPath, target, existed);
      return { pages, bytes: info.size };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  function cancelJob(jobId) {
    const job = jobs.find((entry) => entry.id === jobId);
    if (!job) throw new DomainError('not_found', 'Esa exportación ya no está en el historial.', 404);
    if (activeJob && activeJob.job.id === jobId) {
      activeJob.cancelled = true;
      activeJob.handle?.cancel();
    }
    return { ...job };
  }

  /** Capítulos a partir de las rutas del .dcbook, sin páginas (suficiente para la numeración). */
  function chaptersFromDocuments(bookPath, documents) {
    const folder = dirname(bookPath);
    const chapters = documents.map((chapterPath, index) => {
      const resolved = resolveChapter(bookPath, chapterPath);
      return {
        index,
        path: chapterPath,
        resolved,
        name: basename(chapterPath) || chapterPath,
        pages: 0,
        firstPage: 0,
        outside: !isInside(folder, resolved),
      };
    });
    return {
      path: bookPath,
      styleSource: null,
      styleSourceName: null,
      chapters,
      chaptersCount: chapters.length,
      pagesTotal: 0,
    };
  }

  function parseBookList(list, bookPath) {
    if (!list || !Array.isArray(list.documents)) {
      throw new DomainError('cli_unexpected', 'El CLI no ha devuelto la lista de capítulos.', 502);
    }
    const folder = dirname(bookPath);
    const chapters = list.documents.map((doc, index) => {
      const chapterPath = String(doc?.path ?? '');
      const resolved = resolveChapter(bookPath, chapterPath);
      return {
        index,
        path: chapterPath,
        resolved,
        name: basename(chapterPath) || chapterPath,
        pages: toCount(doc?.pages),
        firstPage: toCount(doc?.firstPage),
        outside: !isInside(folder, resolved),
      };
    });
    const styleSource = Number.isInteger(list.styleSource) ? list.styleSource : null;
    return {
      path: typeof list.path === 'string' ? list.path : bookPath,
      styleSource,
      styleSourceName: styleSource === null ? null : chapters[styleSource]?.name ?? null,
      chapters,
      chaptersCount: chapters.length,
      pagesTotal: chapters.reduce((total, chapter) => total + chapter.pages, 0),
    };
  }

  /**
   * Rutas de los documentos del .dcbook leídas directamente del JSON, sin abrir el libro con el
   * CLI: book.list abre cada documento para recalcular sus páginas y cada vez tarda más. Devuelve
   * null si el archivo no tiene la forma esperada; quien llama recurre entonces al CLI.
   */
  async function readBookDocuments(bookPath) {
    try {
      const raw = await readFile(bookPath, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (!Array.isArray(parsed?.documents)) return null;
      return parsed.documents.map((entry) => String(entry));
    } catch {
      return null;
    }
  }

  async function readBook(bookPath) {
    const script = [
      `book.open ${JSON.stringify({ path: bookPath })}`,
      'book.list {}',
    ].join('\n');
    const { results } = await cli.start(script, { timeoutMs: READ_TIMEOUT_MS }).promise;
    return parseBookList(results?.[1], bookPath);
  }

  function chapterOptions() {
    return {
      sources: CHAPTER_SOURCES.map((id) => ({ id, label: CHAPTER_SOURCE_LABELS[id] })),
      styles: CHAPTER_STYLES.map((id) => ({ id, label: CHAPTER_STYLE_LABELS[id] })),
      maxStart: MAX_CHAPTER_START,
    };
  }

  return {
    init,
    listBooks,
    listJobs,
    addBook,
    getBook,
    removeBook,
    createBook,
    addDocument,
    removeDocument,
    moveDocument,
    relinkDocument,
    scanDocuments,
    openDocument,
    numberingPreview,
    updateNumbering,
    discardPendingNumbering,
    chapterNumbering,
    setChapterNumbering,
    chapterOptions,
    scanFolder,
    startExport,
    cancelJob,
    defaultOutputPath,
    ghostscriptAvailable,
  };
}

class CancelledError extends Error {
  constructor() {
    super('Exportación cancelada.');
    this.code = 'cancelled';
  }
}

async function resolveGhostscript() {
  const override = process.env.GHOSTSCRIPT_BIN;
  if (override && override.trim()) return override.trim();
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\gs', 'C:\\Program Files (x86)\\gs']) {
      try {
        const versions = (await readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()
          .reverse();
        for (const version of versions) {
          const exe = join(root, version, 'bin', 'gswin64c.exe');
          if (await pathExists(exe)) return exe;
        }
      } catch {
        // sin Ghostscript en esa carpeta
      }
    }
    return 'gswin64c';
  }
  return 'gs';
}

function resolveOptions(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new DomainError('bad_request', 'Faltan las opciones de exportación.');
  }
  const flag = (value) => value === true;
  const marksSource = source.marks && typeof source.marks === 'object' ? source.marks : {};
  const range = typeof source.range === 'string' ? source.range.trim() : '';
  if (range.length > 200) throw new DomainError('bad_request', 'El intervalo de páginas es demasiado largo.');
  return {
    standard: STANDARDS.includes(source.standard) ? source.standard : 'none',
    compressImages: flag(source.compressImages),
    spreads: flag(source.spreads),
    bleed: flag(source.bleed),
    tagged: flag(source.tagged),
    marks: {
      crop: flag(marksSource.crop),
      bleed: flag(marksSource.bleed),
      pageInfo: flag(marksSource.pageInfo),
      weight: numberInRange(marksSource.weight, 0.25, 0.05, 10, 'El grosor de las marcas'),
      offset: numberInRange(marksSource.offset, 6, 0, 72, 'El desplazamiento de las marcas'),
    },
    flatten: FLATTENERS.includes(source.flatten) ? source.flatten : '',
    range,
  };
}

/** Compresión de imágenes para el paso de Ghostscript; null si la página no la activa. */
function resolveCompression(source) {
  const src = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  if (src.enabled !== true) return null;
  const channel = (value, methods, defaults) => {
    const v = value && typeof value === 'object' ? value : {};
    const method = methods.includes(v.method) ? v.method : defaults.method;
    const ppi = numberInRange(v.ppi, defaults.ppi, 36, 1200, 'La resolución de las imágenes');
    const above = numberInRange(v.above, Math.round(ppi * 1.5), ppi, 4800, 'El umbral de resolución');
    return {
      downsample: v.downsample === true,
      ppi,
      above,
      method,
      quality: JPEG_QUALITY[v.quality] ? v.quality : defaults.quality,
    };
  };
  return {
    enabled: true,
    color: channel(src.color, IMAGE_METHODS.color, { method: 'jpeg', ppi: 150, above: 225, quality: 'media' }),
    gray: channel(src.gray, IMAGE_METHODS.gray, { method: 'jpeg', ppi: 150, above: 225, quality: 'media' }),
    mono: channel(src.mono, IMAGE_METHODS.mono, { method: 'ccitt', ppi: 300, above: 450, quality: 'media' }),
  };
}

function compressionLabel(compression) {
  if (!compression) return null;
  const describe = (name, channel) => {
    const parts = [];
    if (channel.downsample) parts.push(`${channel.ppi} ppp`);
    parts.push(channel.method === 'jpeg' ? `JPEG ${QUALITY_LABEL[channel.quality]}` : METHOD_LABEL[channel.method]);
    return `${name}: ${parts.join(' ')}`;
  };
  return [
    describe('color', compression.color),
    describe('grises', compression.gray),
    describe('monocromo', compression.mono),
  ].join(' · ');
}

/** Argumentos de Ghostscript para escribir `output` a partir de `inputs`, con la compresión pedida. */
function ghostscriptArgs(output, inputs, compression) {
  const args = [
    '-dBATCH',
    '-dNOPAUSE',
    '-q',
    '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.7',
    '-dAutoRotatePages=/None',
  ];
  if (compression) args.push(...compressionArgs(compression));
  args.push(`-sOutputFile=${output}`, ...inputs);
  return args;
}

function compressionArgs(compression) {
  const args = [];
  const channel = (prefix, settings) => {
    if (settings.downsample) {
      args.push(
        `-dDownsample${prefix}Images=true`,
        `-d${prefix}ImageDownsampleType=/Bicubic`,
        `-d${prefix}ImageResolution=${settings.ppi}`,
        // «para imágenes de más de X ppp» es un umbral absoluto; Ghostscript lo pide como proporción.
        `-d${prefix}ImageDownsampleThreshold=${Number((settings.above / settings.ppi).toFixed(4))}`,
      );
    } else {
      args.push(`-dDownsample${prefix}Images=false`);
    }
    args.push(`-dAutoFilter${prefix}Images=false`, `-d${prefix}ImageFilter=${IMAGE_FILTERS[settings.method]}`);
  };
  channel('Color', compression.color);
  channel('Gray', compression.gray);
  channel('Mono', compression.mono);
  if (compression.color.method === 'jpeg' || compression.gray.method === 'jpeg') {
    // Sin esto los JPEG del documento pasan sin recomprimir y la calidad elegida no se aplica.
    args.push('-dPassThroughJPEGImages=false');
  }
  const jpegChannel = compression.color.method === 'jpeg' ? compression.color : compression.gray;
  const quality = JPEG_QUALITY[jpegChannel.quality];
  if (compression.color.method === 'jpeg' || compression.gray.method === 'jpeg') {
    args.push(`-dJPEGQ=${quality}`);
  }
  return args;
}

function numberInRange(value, fallback, min, max, label) {
  if (value === undefined || value === null) return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new DomainError('bad_request', `${label} debe estar entre ${min} y ${max}.`);
  }
  return number;
}

/** Páginas globales (1-based) de un intervalo como «1-3, 5, 8-»; null si es vacío (todas). */
function parsePageRange(text, total) {
  if (!text) return null;
  const selected = new Set();
  for (const part of text.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const match = /^(\d+)(?:\s*-\s*(\d*))?$/.exec(token);
    if (!match) throw new DomainError('bad_request', `Intervalo de páginas no válido: «${token}».`);
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : match[2] === '' ? total : Number(match[2]);
    if (from < 1 || to > total || from > to) {
      throw new DomainError('bad_request', `El intervalo «${token}» se sale del libro (1–${total}).`);
    }
    for (let page = from; page <= to; page += 1) selected.add(page);
  }
  if (selected.size === 0) throw new DomainError('bad_request', 'El intervalo de páginas está vacío.');
  return selected;
}

function addWarnings(job, chapter, warnings) {
  if (!Array.isArray(warnings)) return;
  for (const warning of warnings.slice(0, MAX_WARNINGS_PER_CHAPTER)) {
    if (job.warnings.length >= MAX_WARNINGS_PER_JOB) {
      job.warningsTruncated = true;
      return;
    }
    job.warnings.push({ chapter, message: String(warning).slice(0, MAX_WARNING_LENGTH) });
  }
}

/**
 * El CLI se niega a exportar el libro entero de una vez cuando sus capítulos suman más de
 * ~170 MiB de PDF: «the book's chapters are more than 170 MiB of PDF: export them in parts».
 */
function isBookTooLargeError(error) {
  return (
    error?.code === 'cli_failed' &&
    /more than \d+ MiB of PDF|export them in parts/i.test(String(error?.message ?? ''))
  );
}

function resolveChapter(bookPath, chapterPath) {
  return isAbsolute(chapterPath) ? normalize(chapterPath) : resolve(dirname(bookPath), chapterPath);
}

/** Clave comparable de una ruta: en Windows las rutas no distinguen mayúsculas. */
function pathKey(filePath) {
  const value = normalize(filePath);
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function samePath(a, b) {
  return pathKey(a) === pathKey(b);
}

function isInside(folder, file) {
  const rest = relative(resolve(folder), resolve(file));
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest);
}

function indexParam(value, max, label) {
  if (value === undefined || value === null) return null;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > max) {
    throw new DomainError('bad_request', `${label} debe estar entre 0 y ${max}.`);
  }
  return number;
}

function cleanBookName(raw) {
  if (typeof raw !== 'string') throw new DomainError('bad_request', 'Falta el nombre del libro.');
  let name = raw.trim();
  if (name.toLowerCase().endsWith(BOOK_EXT)) name = name.slice(0, -BOOK_EXT.length).trim();
  if (!name) throw new DomainError('bad_request', 'Escribe un nombre para el libro.');
  if (name.length > MAX_BOOK_NAME) throw new DomainError('bad_request', 'El nombre del libro es demasiado largo.');
  if (CONTROL_CHARS.test(name) || FORBIDDEN_NAME_CHARS.test(name)) {
    throw new DomainError('bad_request', 'El nombre contiene caracteres no válidos para un archivo.');
  }
  if (name === '.' || name === '..') throw new DomainError('bad_request', 'El nombre no es válido.');
  return `${name}${BOOK_EXT}`;
}

/**
 * Índice que debe tener el origen de estilos tras mover el documento `from` a `to`
 * (quitar el primero e insertar el segundo), para que siga siendo el mismo documento.
 */
function styleSourceAfterMove(styleSource, from, to) {
  if (!Number.isInteger(styleSource)) return null;
  if (styleSource === from) return to;
  if (from < styleSource) return to <= styleSource - 1 ? styleSource : styleSource - 1;
  return to <= styleSource ? styleSource + 1 : styleSource;
}

function sameRoot(a, b) {
  return parse(a).root.toLowerCase() === parse(b).root.toLowerCase();
}

function summaryOf(detail) {
  return {
    chapters: detail.chaptersCount,
    pages: detail.pagesTotal,
    styleSource: detail.styleSource,
  };
}

function toCount(value) {
  return Number.isFinite(value) ? Number(value) : 0;
}

function idFor(bookPath) {
  return createHash('sha1').update(normalize(bookPath).toLowerCase()).digest('hex').slice(0, 16);
}

function cleanAbsolutePath(raw, extension, label) {
  if (typeof raw !== 'string') throw new DomainError('bad_request', `Falta la ruta de ${label.toLowerCase()}.`);
  const value = raw.trim();
  if (!value) throw new DomainError('bad_request', `Falta la ruta de ${label.toLowerCase()}.`);
  if (value.length > 1024) throw new DomainError('bad_request', 'La ruta es demasiado larga.');
  if (CONTROL_CHARS.test(value)) throw new DomainError('bad_request', 'La ruta contiene caracteres no válidos.');
  if (!isAbsolute(value)) {
    throw new DomainError('bad_request', 'Usa una ruta absoluta, por ejemplo C:\\carpeta\\libro.dcbook.');
  }
  const normalized = normalize(value);
  if (extension && extname(normalized).toLowerCase() !== extension) {
    throw new DomainError('bad_request', `${label} debe ser un archivo ${extension}.`);
  }
  return normalized;
}

async function assertFile(filePath, message) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new DomainError('not_found', message, 404);
  }
  if (!info.isFile()) throw new DomainError('not_found', message, 404);
}

async function pathExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFile(file, logger) {
  try {
    const text = await readFile(file, 'utf8');
    return JSON.parse(text);
  } catch (error) {
    if (error?.code !== 'ENOENT') logger?.warn('miniapp.state.unreadable', { code: error?.code ?? 'parse' });
    return null;
  }
}

function isBookEntry(entry) {
  return Boolean(entry) && typeof entry.id === 'string' && typeof entry.path === 'string' && typeof entry.name === 'string';
}

function isJobEntry(entry) {
  return Boolean(entry) && typeof entry.id === 'string' && typeof entry.status === 'string';
}
