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

/**
 * Required source columns and the spellings accepted for each of them.
 *
 * The column of the current period is deliberately absent: its label carries
 * the period it measures ("Promedio 2026A", "Promedio 2026B", "Promedio
 * 2027-1"…), so it is detected by shape instead of by an exact name. The
 * instrument itself stays fixed: 17 reactivos, one row per curso y reactivo.
 */
export const SOURCE_COLUMNS = [
  { key: 'ID programa', aliases: ['id programa', 'idprograma', 'programa'] },
  { key: 'ID especialidad', aliases: ['id especialidad', 'idespecialidad', 'especialidad'] },
  { key: 'ID profesor', aliases: ['id profesor', 'idprofesor', 'profesor', 'docente'] },
  { key: 'Semestre', aliases: ['semestre', 'periodo', 'sem'] },
  { key: 'Reactivo', aliases: ['reactivo', 'reactivos', 'item', 'pregunta'] },
  {
    key: 'Histórico',
    aliases: ['historico', 'promedio historico', 'historico 2025', 'promedio historico 2025'],
    patterns: [/^historico\b/, /^promedio\s+historico\b/],
  },
  { key: 'Comentarios', aliases: ['comentarios', 'comentario', 'comentarios libres'] },
  { key: 'Participaron', aliases: ['participaron', 'participantes', 'respondieron'] },
  { key: 'Convocados', aliases: ['convocados', 'convocadas'] },
];

/** Key used internally for the column that holds the average of the period. */
const CURRENT_COLUMN = 'Promedio del período';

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
  const columns = resolveColumns(header);
  const columnIndex = columns.index;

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
    const current = requireNumber(row[columnIndex[CURRENT_COLUMN]], columns.currentLabel);
    const participants = Math.round(requireNumber(row[columnIndex['Participaron']], 'Participaron'));
    const convened = Math.round(requireNumber(row[columnIndex['Convocados']], 'Convocados'));
    const comments = splitComments(row[columnIndex['Comentarios']]);
    commentCount += comments.length;

    const percentRaw =
      columns.participationPercentPosition === -1
        ? null
        : row[columns.participationPercentPosition];
    const participationPercent =
      percentRaw === null || percentRaw === undefined || percentRaw === ''
        ? null
        : requireNumber(percentRaw, columns.participationPercentLabel ?? 'Participación');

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
      participationPercent,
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

    // A course can be split between several docentes, each one with their own
    // group of students, so participation is counted per (curso, docente) and
    // then summed for the course.
    /** @type {Map<string, { teacher: string, records: any[], variants: Map<string, number>, participationPercent: number | null }>} */
    const groupsByTeacher = new Map();
    for (const record of records) {
      const key = record.teacher || '';
      let group = groupsByTeacher.get(key);
      if (!group) {
        group = { teacher: key, records: [], variants: new Map(), participationPercent: null };
        groupsByTeacher.set(key, group);
      }
      group.records.push(record);
      const variantKey = `${record.participants}/${record.convened}`;
      group.variants.set(variantKey, (group.variants.get(variantKey) ?? 0) + 1);
      if (group.participationPercent === null && record.participationPercent !== null) {
        group.participationPercent = record.participationPercent;
      }
    }

    const groups = [...groupsByTeacher.values()]
      .map((group) => {
        const variants = [...group.variants.entries()]
          .map(([key, count]) => {
            const [groupParticipants, groupConvened] = key.split('/').map(Number);
            return { participants: groupParticipants, convened: groupConvened, items: count };
          })
          .sort((left, right) => right.items - left.items);
        const first = group.records[0];
        const computed = first.convened > 0 ? (first.participants / first.convened) * 100 : null;
        const declared = group.participationPercent;
        return {
          teacher: group.teacher,
          teacherLabel: group.teacher || '(sin docente)',
          participants: first.participants,
          convened: first.convened,
          items: group.records.length,
          variants,
          participationPercentComputed: computed === null ? null : Math.round(computed * 100) / 100,
          participationPercentDeclared: declared,
          participationPercent:
            declared ?? (computed === null ? null : Math.round(computed * 100) / 100),
          participationPercentSource: declared === null ? 'calculada' : 'declarada',
        };
      })
      .sort((left, right) => left.teacherLabel.localeCompare(right.teacherLabel, 'es'));

    const participants = groups.reduce((total, group) => total + group.participants, 0);
    const convened = groups.reduce((total, group) => total + group.convened, 0);
    const declaredGroups = groups.filter((group) => group.participationPercentDeclared !== null);
    const weighted = declaredGroups.reduce(
      (total, group) => total + (group.participationPercent ?? 0) * group.convened,
      0,
    );
    const weightedDenominator = groups.reduce(
      (total, group) => total + (group.participationPercent !== null ? group.convened : 0),
      0,
    );
    const participationPercent =
      weightedDenominator > 0
        ? Math.round((weighted / weightedDenominator) * 100) / 100
        : convened > 0
          ? Math.round((participants / convened) * 10000) / 100
          : null;

    const variantCounts = new Map();
    for (const group of groups) {
      for (const variant of group.variants) {
        const key = `${variant.participants}/${variant.convened}`;
        variantCounts.set(key, (variantCounts.get(key) ?? 0) + variant.items);
      }
    }
    const participationVariants = [...variantCounts.entries()]
      .map(([key, count]) => {
        const [pairParticipants, pairConvened] = key.split('/').map(Number);
        return { participants: pairParticipants, convened: pairConvened, items: count };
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
      groups,
      participationPercent,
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

  const notes = buildDataNotes(courses, allRecords, columns);

  return {
    meta: {
      sourceFile: 'Estadística.xlsx',
      sourceSheets: sheets.map((sheet) => sheet.name),
      evaluationPeriod: columns.currentPeriod,
      historicalLabel: columns.historicalLabel,
      currentLabel: columns.currentLabel,
      participationPercentLabel: columns.participationPercentLabel,
      extraColumns: columns.extraColumns,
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
 * Find the first column that matches an alias or a pattern.
 *
 * @param {string[]} folded
 * @param {Set<number>} used
 * @param {string[]} aliases
 * @param {RegExp[]} [patterns]
 * @returns {number}
 */
function findColumn(folded, used, aliases, patterns = []) {
  for (const alias of aliases) {
    const position = folded.indexOf(foldKey(alias));
    if (position !== -1 && !used.has(position)) return position;
  }
  for (let position = 0; position < folded.length; position += 1) {
    if (used.has(position)) continue;
    if (patterns.some((pattern) => pattern.test(folded[position]))) return position;
  }
  return -1;
}

/**
 * Read the period carried by a header of the form "Promedio <período>".
 *
 * A header that names no period ("Promedio actual" or a bare "Promedio") is
 * accepted too: that is what a template reused every semester needs. It
 * returns an empty period in that case.
 *
 * @param {string} label
 * @returns {string | null} the period, an empty string when the header names
 *   none, or null when the header is not an average column at all.
 */
function readPeriod(label) {
  const match = /^promedio\s*(.*)$/i.exec(String(label ?? '').trim());
  if (!match) return null;
  const rest = match[1].trim();
  const foldedRest = foldKey(rest);
  if (rest === '' || foldedRest === 'actual' || foldedRest === 'current') return '';
  return rest;
}

/**
 * Distance between two strings, used to spot a header that is almost
 * "Promedio" and to suggest the right spelling.
 *
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function editDistance(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_unused, index) => index);
  for (let i = 0; i < left.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i + 1;
    for (let j = 0; j < right.length; j += 1) {
      const above = previous[j + 1];
      const cost = left[i] === right[j] ? 0 : 1;
      previous[j + 1] = Math.min(previous[j + 1] + 1, previous[j] + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return previous[right.length];
}

/**
 * Resolve the columns of the evaluation sheet.
 *
 * The file is allowed to differ from the bundled one: the period column is
 * named after the period it measures, an optional column may declare the
 * participation percentage per docente, and extra columns are ignored instead
 * of rejected, so an edited template can be imported without reshaping it.
 *
 * @param {string[]} header
 * @returns {{ index: Record<string, number>, currentLabel: string, currentPeriod: string, historicalLabel: string, participationPercentLabel: string | null, participationPercentPosition: number, extraColumns: string[] }}
 */
function resolveColumns(header) {
  const folded = header.map(foldKey);
  const used = new Set();
  /** @type {Record<string, number>} */
  const index = {};
  const missing = [];

  for (const column of SOURCE_COLUMNS) {
    const position = findColumn(folded, used, column.aliases, column.patterns);
    if (position === -1) missing.push(column.key);
    else {
      index[column.key] = position;
      used.add(position);
    }
  }

  // The historical column can also be spelled "Promedio histórico"; it must be
  // claimed before the current-period column is detected.
  const historicalPosition = index['Histórico'];
  const historicalLabel = historicalPosition === -1 ? 'Histórico' : header[historicalPosition];

  const candidates = [];
  for (let position = 0; position < header.length; position += 1) {
    if (used.has(position)) continue;
    const period = readPeriod(header[position]);
    if (period === null) continue;
    candidates.push({ position, label: header[position], period });
  }

  const found = header.filter((cell) => cell !== '').join(' | ');
  const problems = [];
  if (missing.length > 0) problems.push(`Columnas faltantes: ${missing.join(', ')}.`);

  // "Promedio actual" and a specific "Promedio <período>" can coexist: the
  // specific one wins.
  const specific = candidates.filter((candidate) => candidate.period !== '');
  /** @type {{ position: number, label: string, period: string } | null} */
  let selected = null;
  if (candidates.length === 1) selected = candidates[0];
  else if (specific.length === 1) selected = specific[0];

  if (candidates.length === 0) {
    problems.push(
      'No se encontró la columna del promedio del período (se espera un encabezado como "Promedio 2027A" o "Promedio actual").',
    );
    const nearMiss = header
      .filter((_label, position) => !used.has(position))
      .map((label) => ({ label, distance: editDistance(foldKey(label).split(' ')[0], 'promedio') }))
      .filter((entry) => entry.distance > 0 && entry.distance <= 2)
      .sort((left, right) => left.distance - right.distance);
    if (nearMiss.length > 0) {
      problems.push(
        `El encabezado "${nearMiss[0].label}" parece un error de escritura: renómbralo a "Promedio <período>" (por ejemplo "Promedio 2027A") o a "Promedio actual".`,
      );
    }
  } else if (selected === null) {
    problems.push(
      `Hay varias columnas de promedio (${candidates
        .map((candidate) => candidate.label)
        .join(', ')}) y no se sabe cuál es la del período. Deja en el archivo solo la que quieras analizar.`,
    );
  }
  if (problems.length > 0) {
    problems.push(`Encabezados encontrados: ${found || '(ninguno)'}.`);
    throw new DatasetFormatError(
      'El archivo no cumple el formato de evaluaciones esperado.',
      problems,
    );
  }

  const current = selected;
  index[CURRENT_COLUMN] = current.position;
  used.add(current.position);
  for (const candidate of candidates) used.add(candidate.position);

  // Optional column with the participation percentage declared by the user.
  let participationPercentPosition = -1;
  for (let position = 0; position < header.length; position += 1) {
    if (used.has(position)) continue;
    const name = folded[position];
    if (name.includes('participacion') || (name.includes('porcentaje') && name.includes('particip'))) {
      participationPercentPosition = position;
      break;
    }
  }
  if (participationPercentPosition !== -1) used.add(participationPercentPosition);

  const extraColumns = [];
  for (let position = 0; position < header.length; position += 1) {
    if (!used.has(position) && header[position]) extraColumns.push(header[position]);
  }

  return {
    index,
    currentLabel: current.label,
    currentPeriod: current.period,
    historicalLabel,
    participationPercentLabel:
      participationPercentPosition === -1 ? null : header[participationPercentPosition],
    participationPercentPosition,
    extraColumns,
  };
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
 * @param {{ participationPercentLabel: string | null, extraColumns: string[] }} columns
 * @returns {{ id: string, tone: string, text: string }[]}
 */
function buildDataNotes(courses, records, columns) {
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

  const splitCourses = courses.filter((course) => course.groups.length > 1);
  if (splitCourses.length > 0) {
    notes.push({
      id: 'clases-divididas',
      tone: 'neutral',
      text: `${splitCourses.length} ${splitCourses.length === 1 ? 'curso se divide' : 'cursos se dividen'} entre varios docentes con grupos de alumnos distintos (${splitCourses
        .map(
          (course) =>
            `${course.id}: ${course.groups
              .map(
                (group) =>
                  `${group.teacherLabel} ${group.participants}/${group.convened}${
                    group.participationPercent !== null ? ` (${group.participationPercent} %)` : ''
                  }`,
              )
              .join(' + ')}`,
        )
        .join('; ')}); la participación se cuenta por grupo de docente.`,
    });
  }

  if (columns.participationPercentLabel) {
    const declared = courses
      .flatMap((course) => course.groups)
      .filter((group) => group.participationPercentDeclared !== null);
    const mismatched = declared.filter(
      (group) =>
        group.participationPercentComputed !== null &&
        Math.abs(group.participationPercentDeclared - group.participationPercentComputed) > 0.5,
    );
    notes.push({
      id: 'participacion-declarada',
      tone: mismatched.length > 0 ? 'warning' : 'neutral',
      text:
        `La columna "${columns.participationPercentLabel}" declara la participación por docente y se usa en lugar de la calculada en ${declared.length} ${declared.length === 1 ? 'grupo' : 'grupos'}` +
        (mismatched.length > 0
          ? `; ${mismatched.length} difieren de la calculada (${mismatched
              .map(
                (group) =>
                  `${group.teacherLabel}: ${group.participationPercentDeclared} % frente a ${group.participationPercentComputed} %`,
              )
              .join('; ')}).`
          : '.'),
    });
  }

  if (columns.extraColumns.length > 0) {
    notes.push({
      id: 'columnas-extra',
      tone: 'neutral',
      text: `El archivo trae ${columns.extraColumns.length} ${columns.extraColumns.length === 1 ? 'columna que el tablero no usa' : 'columnas que el tablero no usa'} (${columns.extraColumns.join(', ')}); se ignoran sin alterar los cálculos.`,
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
