/**
 * Normalises an evaluation workbook into the fixed analysis contract used by the dashboard.
 *
 * The instrument is fixed by contract and is never inferred from the imported file:
 * 10 source columns, 17 reactivos numbered 1..17, and one complete record per
 * (curso, reactivo) pair. A workbook that does not honour that contract is rejected
 * with an explicit message instead of being silently reshaped.
 */

import { readWorkbook, WorkbookError } from './xlsx.mjs';

export const ITEM_COUNT = 17;
export const STATISTICS_SHEET = 'estadistica';
export const ROSTER_SHEET = 'padron';

export const SOURCE_COLUMNS = [
  'ID programa',
  'ID especialidad',
  'ID profesor',
  'Semestre',
  'Reactivo',
  'Histórico',
  'Promedio 2026A',
  'Comentarios',
  'Participaron',
  'Convocados',
];

export class DatasetFormatError extends Error {
  /** @param {string} message @param {string[]} [details] */
  constructor(message, details = []) {
    super(message);
    this.name = 'DatasetFormatError';
    this.details = details;
  }
}

/**
 * @param {string} value
 * @returns {string}
 */
function foldKey(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+$/g, '').trim();
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanMultiline(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[ \t]+\n/g, '\n').trim();
}

/**
 * Split the free-text cell into individual student comments.
 * @param {unknown} value
 * @returns {string[]}
 */
export function splitComments(value) {
  if (value === null || value === undefined) return [];
  const text = String(value);
  if (!text.trim()) return [];
  return text
    .split('|')
    .map((part) => cleanMultiline(part.trim().replace(/^"|"$/g, '').trim()))
    .filter((part) => part.length > 0);
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {number}
 */
function requireNumber(value, label) {
  if (value === null || value === undefined || value === '') {
    throw new DatasetFormatError(`Falta el valor numérico de "${label}".`);
  }
  const numeric = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  if (!Number.isFinite(numeric)) {
    throw new DatasetFormatError(`El valor de "${label}" no es numérico: "${String(value).slice(0, 40)}".`);
  }
  return numeric;
}

/**
 * Describe how a course's response count compares with the number of students summoned.
 * @param {{ participants: number, convened: number, items: number }[]} variants
 * @returns {'more' | 'less' | 'mixed' | null}
 */
function describeParticipationGap(variants) {
  if (variants.length === 0) return null;
  if (variants.length > 1) return 'mixed';
  const only = variants[0];
  if (only.participants === only.convened) return null;
  return only.participants > only.convened ? 'more' : 'less';
}

/**
 * @param {string} name
 * @param {unknown} value
 * @returns {string}
 */
function deriveSpecialty(name, value) {
  const text = cleanText(value);
  if (text) return text;
  return name.replace(/^Maestría en\s+/i, '').trim() || name;
}

/**
 * Read a workbook and return the normalised dataset.
 * @param {Buffer} buffer
 * @returns {object}
 */
export function buildDataset(buffer) {
  const { sheets } = readWorkbook(buffer);
  const statisticsSheet = sheets.find((sheet) => foldKey(sheet.name) === STATISTICS_SHEET);
  if (!statisticsSheet) {
    throw new DatasetFormatError(
      `El libro no contiene la hoja "${STATISTICS_SHEET}" con las evaluaciones.`,
      [`Hojas encontradas: ${sheets.map((sheet) => sheet.name).join(', ')}`],
    );
  }
  const rosterSheet = sheets.find((sheet) => foldKey(sheet.name) === ROSTER_SHEET);

  const { header, rows } = readGrid(statisticsSheet.rows);
  const columnIndex = resolveColumns(header);

  const roster = rosterSheet ? readRoster(rosterSheet.rows) : new Map();

  /** @type {Map<number, string>} */
  const itemText = new Map();
  /** @type {Map<string, any[]>} */
  const byCourse = new Map();
  /** @type {Map<string, { teacher: string, term: string }>} */
  const courseHeader = new Map();
  /** @type {any[]} */
  const allRecords = [];
  let commentCount = 0;
  let recordCount = 0;

  for (const row of rows) {
    const courseId = cleanText(row[columnIndex['ID programa']]);
    if (!courseId) continue;
    const teacher = cleanText(row[columnIndex['ID profesor']]);
    const term = cleanText(row[columnIndex['Semestre']]);
    const rawItem = cleanText(row[columnIndex['Reactivo']]);
    const itemMatch = /^(\d+)\s*(.*)$/.exec(rawItem);
    if (!itemMatch) {
      throw new DatasetFormatError(`El reactivo "${rawItem.slice(0, 60)}" no empieza con un número.`);
    }
    const item = Number.parseInt(itemMatch[1], 10);
    const text = cleanMultiline(itemMatch[2]);
    if (item < 1 || item > ITEM_COUNT) {
      throw new DatasetFormatError(
        `El reactivo ${item} está fuera del instrumento esperado (1..${ITEM_COUNT}).`,
      );
    }
    if (itemText.has(item) && itemText.get(item) !== text) {
      throw new DatasetFormatError(`El reactivo ${item} tiene textos distintos entre cursos.`);
    }
    itemText.set(item, text);

    const historicalRaw = row[columnIndex['Histórico']];
    const historical =
      historicalRaw === null || historicalRaw === undefined || historicalRaw === ''
        ? null
        : requireNumber(historicalRaw, 'Histórico');
    const current = requireNumber(row[columnIndex['Promedio 2026A']], 'Promedio 2026A');
    const participants = Math.round(requireNumber(row[columnIndex['Participaron']], 'Participaron'));
    const convened = Math.round(requireNumber(row[columnIndex['Convocados']], 'Convocados'));
    const comments = splitComments(row[columnIndex['Comentarios']]);
    commentCount += comments.length;

    const record = {
      course: courseId,
      teacher,
      term,
      specialtyRaw: cleanText(row[columnIndex['ID especialidad']]),
      item,
      historical: historical === null ? null : Math.round(historical * 10000) / 10000,
      current: Math.round(current * 10000) / 10000,
      participants,
      convened,
      comments,
    };
    recordCount += 1;
    allRecords.push(record);
    if (!byCourse.has(courseId)) {
      byCourse.set(courseId, []);
      courseHeader.set(courseId, { teacher, term });
    }
    byCourse.get(courseId).push(record);
  }

  if (byCourse.size === 0) {
    throw new DatasetFormatError('La hoja de evaluaciones no contiene registros.');
  }
  if (itemText.size !== ITEM_COUNT) {
    throw new DatasetFormatError(
      `El instrumento debe tener ${ITEM_COUNT} reactivos y el archivo contiene ${itemText.size}.`,
    );
  }
  for (let item = 1; item <= ITEM_COUNT; item += 1) {
    if (!itemText.has(item)) throw new DatasetFormatError(`Falta el reactivo ${item} en el archivo.`);
  }

  const courses = [];
  for (const [courseId, records] of byCourse) {
    const items = new Set(records.map((record) => record.item));
    if (items.size !== ITEM_COUNT) {
      throw new DatasetFormatError(
        `El curso ${courseId} no tiene los ${ITEM_COUNT} reactivos (tiene ${items.size}).`,
      );
    }
    const teachers = [...new Set(records.map((record) => record.teacher))].filter(Boolean);
    const rosterEntry = roster.get(courseId);
    const { teacher, term } = courseHeader.get(courseId);
    const specialtyRaw = cleanText(records[0].specialtyRaw);
    const participants = records[0].participants;
    const convened = records[0].convened;

    const variantCounts = new Map();
    for (const record of records) {
      const key = `${record.participants}/${record.convened}`;
      variantCounts.set(key, (variantCounts.get(key) ?? 0) + 1);
    }
    const participationVariants = [...variantCounts.entries()]
      .map(([key, items]) => {
        const [pairParticipants, pairConvened] = key.split('/').map(Number);
        return { participants: pairParticipants, convened: pairConvened, items };
      })
      .sort((left, right) => right.items - left.items);

    const specialtySource = specialtyRaw || rosterEntry?.specialty || '';
    const program = rosterEntry?.program ?? '';
    courses.push({
      id: courseId,
      teacher: teachers[0] ?? teacher ?? '',
      teachers,
      coTaught: teachers.length > 1,
      subject: rosterEntry?.subject ?? '',
      program,
      specialty: deriveSpecialty(program, specialtySource),
      specialtyFromSource: specialtyRaw,
      term,
      participants,
      convened,
      participationVariants,
      participationStable: participationVariants.length === 1,
      participationGap: describeParticipationGap(participationVariants),
      historicalAvailable: records.some((record) => record.historical !== null),
      commentCount: records.reduce((total, record) => total + record.comments.length, 0),
    });
  }
  courses.sort((left, right) => left.id.localeCompare(right.id));

  const items = Array.from({ length: ITEM_COUNT }, (_unused, index) => ({
    id: index + 1,
    text: itemText.get(index + 1) ?? '',
  }));

  const teachers = [
    ...new Set(allRecords.map((record) => record.teacher).filter(Boolean)),
  ].sort((left, right) => left.localeCompare(right, 'es'));

  const notes = buildDataNotes(courses, allRecords);

  return {
    meta: {
      sourceFile: 'Estadística.xlsx',
      sourceSheets: sheets.map((sheet) => sheet.name),
      evaluationPeriod: '2026A',
      historicalLabel: 'Histórico',
      currentLabel: 'Promedio 2026A',
      records: recordCount,
      courses: courses.length,
      teachers: teachers.length,
      items: items.length,
      comments: commentCount,
      rosterAvailable: Boolean(rosterSheet),
    },
    items,
    courses,
    teachers,
    records: allRecords,
    notes,
  };
}

/**
 * @param {(string | number | null)[][]} grid
 * @returns {{ header: string[], rows: (string | number | null)[][] }}
 */
function readGrid(grid) {
  const headerIndex = grid.findIndex((row) => row.some((cell) => cleanText(cell) !== ''));
  if (headerIndex === -1) throw new DatasetFormatError('La hoja de evaluaciones está vacía.');
  const header = grid[headerIndex].map((cell) => cleanText(cell));
  const rows = grid.slice(headerIndex + 1).filter((row) => row.some((cell) => cleanText(cell) !== ''));
  return { header, rows };
}

/**
 * @param {string[]} header
 * @returns {Record<string, number>}
 */
function resolveColumns(header) {
  const folded = header.map(foldKey);
  /** @type {Record<string, number>} */
  const index = {};
  const missing = [];
  const unexpected = [];

  for (const column of SOURCE_COLUMNS) {
    const position = folded.indexOf(foldKey(column));
    if (position === -1) missing.push(column);
    else index[column] = position;
  }
  const known = new Set(SOURCE_COLUMNS.map(foldKey));
  for (let position = 0; position < header.length; position += 1) {
    if (!known.has(folded[position]) && folded[position] !== '') unexpected.push(header[position]);
  }

  if (missing.length > 0 || unexpected.length > 0) {
    const details = [];
    if (missing.length > 0) details.push(`Columnas faltantes: ${missing.join(', ')}.`);
    if (unexpected.length > 0) details.push(`Columnas no esperadas: ${unexpected.join(', ')}.`);
    throw new DatasetFormatError(
      'El archivo no cumple el formato de evaluaciones esperado (10 columnas fijas).',
      details,
    );
  }
  return index;
}

/**
 * @param {(string | number | null)[][]} grid
 * @returns {Map<string, { subject: string, program: string, specialty: string }>}
 */
function readRoster(grid) {
  const { header, rows } = readGrid(grid);
  const folded = header.map(foldKey);
  const pick = (name) => {
    const position = folded.indexOf(foldKey(name));
    return position === -1 ? -1 : position;
  };
  const idColumn = pick('ID');
  const nameColumn = pick('Nombre');
  const subjectColumn = pick('Materia');
  const programColumn = pick('Programa');
  const specialtyColumn = pick('Especialidad');

  /** @type {Map<string, { subject: string, program: string, specialty: string }>} */
  const roster = new Map();
  for (const row of rows) {
    const id = cleanText(idColumn === -1 ? row[0] : row[idColumn]);
    if (!id) continue;
    roster.set(id, {
      subject: subjectColumn === -1 ? '' : cleanText(row[subjectColumn]),
      program: programColumn === -1 ? '' : cleanText(row[programColumn]),
      specialty: specialtyColumn === -1 ? '' : cleanText(row[specialtyColumn]),
    });
  }
  return roster;
}

/**
 * Describe the anomalies actually present in the data.
 * @param {any[]} courses
 * @param {any[]} records
 * @returns {{ id: string, tone: string, text: string }[]}
 */
function buildDataNotes(courses, records) {
  const notes = [];

  const more = courses.filter((course) => course.participationGap === 'more');
  const less = courses.filter((course) => course.participationGap === 'less');
  const mixed = courses.filter((course) => course.participationGap === 'mixed');
  if (more.length > 0) {
    notes.push({
      id: 'participacion-mayor',
      tone: 'warning',
      text: `${more.length} ${more.length === 1 ? 'curso reporta' : 'cursos reportan'} más respuestas que estudiantes convocados (${more
        .map((course) => `${course.id}: ${course.participants}/${course.convened}`)
        .join(', ')}).`,
    });
  }
  if (less.length > 0) {
    notes.push({
      id: 'participacion-menor',
      tone: 'warning',
      text: `${less.length} ${less.length === 1 ? 'curso no alcanza' : 'cursos no alcanzan'} la totalidad de los convocados (${less
        .map((course) => `${course.id}: ${course.participants}/${course.convened}`)
        .join(', ')}).`,
    });
  }
  if (mixed.length > 0) {
    notes.push({
      id: 'participacion-mixta',
      tone: 'warning',
      text: `${mixed.length} ${mixed.length === 1 ? 'curso combina' : 'cursos combinan'} grupos de respuesta distintos entre reactivos (${mixed
        .map(
          (course) =>
            `${course.id}: ${course.participationVariants
              .map((variant) => `${variant.participants}/${variant.convened} en ${variant.items} reactivos`)
              .join(' y ')}`,
        )
        .join('; ')}).`,
    });
  }

  const withoutHistory = courses.filter((course) => !course.historicalAvailable);
  if (withoutHistory.length > 0) {
    notes.push({
      id: 'sin-historico',
      tone: 'neutral',
      text: `${withoutHistory.length} de ${courses.length} cursos no tienen línea base histórica (${withoutHistory
        .map((course) => course.id)
        .join(', ')}); la comparación contra el histórico se calcula solo sobre los que sí la tienen.`,
    });
  }

  const coTaught = courses.filter((course) => course.coTaught);
  if (coTaught.length > 0) {
    notes.push({
      id: 'codocencia',
      tone: 'neutral',
      text: `${coTaught.length} ${coTaught.length === 1 ? 'curso es impartido' : 'cursos son impartidos'} por más de un docente (${coTaught
        .map((course) => `${course.id}: ${course.teachers.join(' + ')}`)
        .join('; ')}).`,
    });
  }

  const teachersWithSeveral = [];
  const byTeacher = new Map();
  for (const course of courses) {
    const list = byTeacher.get(course.teacher) ?? [];
    list.push(course.id);
    byTeacher.set(course.teacher, list);
  }
  for (const [teacher, list] of byTeacher) {
    if (list.length > 1) teachersWithSeveral.push(`${teacher} (${list.join(', ')})`);
  }
  if (teachersWithSeveral.length > 0) {
    notes.push({
      id: 'docentes-multiples',
      tone: 'neutral',
      text: `${teachersWithSeveral.length} docentes imparten más de un curso en el periodo: ${teachersWithSeveral.join('; ')}.`,
    });
  }

  const commentItems = new Set();
  for (const record of records) {
    if (record.comments.length > 0) commentItems.add(record.item);
  }
  if (commentItems.size > 0) {
    const list = [...commentItems].sort((left, right) => left - right);
    notes.push({
      id: 'comentarios-reactivo',
      tone: 'neutral',
      text:
        list.length === 1
          ? `Los comentarios libres se registran en el reactivo ${list[0]} de la hoja de origen.`
          : `Los comentarios libres se registran en los reactivos ${list.join(', ')} de la hoja de origen.`,
    });
  }

  if (notes.length === 0) {
    notes.push({ id: 'sin-anomalias', tone: 'neutral', text: 'No se detectaron anomalías de participación ni huecos en el histórico.' });
  }
  return notes;
}

export { WorkbookError };
