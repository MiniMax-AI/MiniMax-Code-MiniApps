import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { computeAnthro, computePerf, computeNutrition, computeScreener, ageFrom, toNum, round } from './calc.mjs';

const AGENT_NAME = 'deportologo-nutricionista';
const MAX_BODY = 1024 * 1024;

export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const storeFile = join(context.dataDir, 'store.json');
  await mkdir(context.dataDir, { recursive: true });

  let state = await loadStore(storeFile);
  let writeChain = Promise.resolve();

  const persist = () => {
    state.updatedAt = new Date().toISOString();
    const snapshot = JSON.stringify(state, null, 2);
    writeChain = writeChain.then(async () => {
      const tmp = `${storeFile}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, storeFile);
    }).catch((error) => context.logger?.warn?.(`store.persist_failed: ${error?.message ?? error}`));
    return writeChain;
  };

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://miniapp.local');
      const path = url.pathname;

      if (request.method === 'GET' && (path === '/' || path === '/dashboard')) {
        return sendFile(response, join(clientDir, 'index.html'), 'text/html; charset=utf-8');
      }
      if (request.method === 'GET' && path === '/app.js') return sendFile(response, join(clientDir, 'app.js'), 'text/javascript; charset=utf-8');
      if (request.method === 'GET' && path === '/app.css') return sendFile(response, join(clientDir, 'app.css'), 'text/css; charset=utf-8');
      if (request.method === 'GET' && path === '/favicon.ico') { response.writeHead(204); response.end(); return; }

      if (path === '/api/health' && request.method === 'GET') return sendJson(response, 200, { ok: true, agent: AGENT_NAME });
      if (path === '/api/state' && request.method === 'GET') return sendJson(response, 200, { ok: true, state: enrich(state), meta: { agent: AGENT_NAME } });
      if (path === '/api/profile' && request.method === 'POST') {
        const body = await readJson(request);
        state.profile = validateProfile(body, state.profile);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state) });
      }
      if (path === '/api/screener' && request.method === 'POST') {
        const body = await readJson(request);
        state.screener = validateScreener(body, state.screener);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state) });
      }
      if (path === '/api/anthro' && request.method === 'POST') {
        const body = await readJson(request);
        const rec = validateAnthro(body);
        rec.id = randomUUID();
        state.anthro.push(rec);
        sortByDate(state.anthro);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state), id: rec.id });
      }
      if (path === '/api/perf' && request.method === 'POST') {
        const body = await readJson(request);
        const rec = validatePerf(body);
        rec.id = randomUUID();
        state.perf.push(rec);
        sortByDate(state.perf);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state), id: rec.id });
      }
      if (path === '/api/nutrition' && request.method === 'POST') {
        const body = await readJson(request);
        const rec = validateNutrition(body);
        rec.id = randomUUID();
        state.nutrition.push(rec);
        sortByDate(state.nutrition);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state), id: rec.id });
      }
      if (path === '/api/intake' && request.method === 'POST') {
        const body = await readJson(request);
        const rec = validateIntake(body);
        rec.id = randomUUID();
        state.intakeLogs.push(rec);
        sortByDate(state.intakeLogs);
        if (state.intakeLogs.length > 400) state.intakeLogs = state.intakeLogs.slice(-400);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state), id: rec.id });
      }
      const delMatch = path.match(/^\/api\/(anthro|perf|nutrition|intake)\/([a-f0-9-]{8,64})$/);
      if (delMatch && request.method === 'DELETE') {
        const key = delMatch[1] === 'intake' ? 'intakeLogs' : delMatch[1];
        const before = state[key].length;
        state[key] = state[key].filter((r) => r.id !== delMatch[2]);
        if (state[key].length === before) return sendJson(response, 404, { ok: false, error: 'No encontrada' });
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state) });
      }

      if (path === '/api/agent/analyze' && request.method === 'POST') {
        const enriched = enrich(state);
        const prompt = buildAnalysisPrompt(state, enriched);
        const result = await runAgent(context, prompt, null);
        state.chat = {
          sessionId: result.sessionId ?? null,
          messages: [
            { role: 'user', kind: 'analysis', text: 'Analizá mis últimas mediciones', at: new Date().toISOString() },
            { role: 'agent', kind: 'report', text: result.text || '(sin texto)', at: new Date().toISOString(), status: result.status }
          ]
        };
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state), result: { status: result.status, sessionId: result.sessionId, turnId: result.turnId } });
      }
      if (path === '/api/agent/chat' && request.method === 'POST') {
        const body = await readJson(request);
        const text = cleanStr(body.text, 4000);
        if (!text) return sendJson(response, 400, { ok: false, error: 'Escribí una pregunta.' });
        const enriched = enrich(state);
        let result;
        try {
          result = await runAgent(context, text, state.chat.sessionId);
        } catch (error) {
          if (error?.code === 'SESSION_NOT_FOUND' || error?.code === 'INVALID_ARGUMENTS') {
            state.chat.sessionId = null;
            result = await runAgent(context, buildAnalysisPrompt(state, enriched, text), null);
          } else {
            throw error;
          }
        }
        state.chat.sessionId = result.sessionId ?? state.chat.sessionId;
        state.chat.messages.push({ role: 'user', kind: 'chat', text, at: new Date().toISOString() });
        state.chat.messages.push({ role: 'agent', kind: 'chat', text: result.text || '(sin texto)', at: new Date().toISOString(), status: result.status });
        if (state.chat.messages.length > 60) state.chat.messages = state.chat.messages.slice(-60);
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state), result: { status: result.status, sessionId: result.sessionId, turnId: result.turnId } });
      }
      if (path === '/api/agent/reset' && request.method === 'POST') {
        state.chat = { sessionId: null, messages: [] };
        await persist();
        return sendJson(response, 200, { ok: true, state: enrich(state) });
      }

      return sendJson(response, 404, { ok: false, error: 'not_found' });
    } catch (error) {
      if (error?.status === 400) return sendJson(response, 400, { ok: false, error: error.message });
      if (error?.code && ['PERMISSION_DENIED', 'APPROVAL_REQUIRED', 'NOT_PERMITTED', 'AGENT_UNAVAILABLE', 'AGENT_OUTCOME_UNKNOWN', 'REQUEST_CANCELLED', 'BUSY', 'INVALID_ARGUMENTS', 'RESULT_UNKNOWN'].includes(error.code)) {
        return sendJson(response, 502, { ok: false, code: error.code, error: agentErrorMessage(error.code, error.message) });
      }
      context.logger?.warn?.(`request.failed: ${error?.message ?? error}`);
      return sendJson(response, 500, { ok: false, error: 'Error interno de la Mini App.' });
    }
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger?.info?.('mediciones-deportologia.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(() => resolve(), 1500).unref?.();
    });
    return disposal;
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}

// ───────────────────────── store ─────────────────────────
function defaultState() {
  return {
    profile: { name: 'Atleta', birthDate: '', sex: '', heightCm: null, activityFactor: 1.55, goal: 'recomp', daysPerWeek: 3, trainingVolume: 'moderate', notes: '' },
    screener: { parq: Array(7).fill(null), reds: {}, pain: { level: null, note: '' }, updatedAt: null },
    anthro: [], perf: [], nutrition: [], intakeLogs: [],
    chat: { sessionId: null, messages: [] },
    updatedAt: null
  };
}
async function loadStore(file) {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    const base = defaultState();
    return {
      ...base, ...raw,
      profile: { ...base.profile, ...(raw.profile || {}) },
      screener: { ...base.screener, ...(raw.screener || {}) },
      chat: { ...base.chat, ...(raw.chat || {}) },
      anthro: Array.isArray(raw.anthro) ? raw.anthro : [],
      perf: Array.isArray(raw.perf) ? raw.perf : [],
      nutrition: Array.isArray(raw.nutrition) ? raw.nutrition : [],
      intakeLogs: Array.isArray(raw.intakeLogs) ? raw.intakeLogs : []
    };
  } catch {
    return defaultState();
  }
}
const sortByDate = (arr) => arr.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.id).localeCompare(String(b.id)));

// ───────────────────────── enrichment ─────────────────────────
function enrich(state) {
  const profile = state.profile;
  const anthro = state.anthro.map((r) => ({ ...r }));
  const perf = state.perf.map((r) => ({ ...r }));
  const nutrition = state.nutrition.map((r) => ({ ...r }));

  sortByDate(anthro); sortByDate(perf); sortByDate(nutrition);
  let prevAnthroVals = null;
  const enrichedAnthro = anthro.map((r) => {
    const c = computeAnthro(profile, r);
    const deltas = {};
    if (prevAnthroVals) {
      for (const [k, d] of [['weightKg', 1], ['waistCm', 1], ['bodyFatPct', 1], ['fatMassKg', 1], ['leanMassKg', 1]]) {
        const a = c.values[k], b = prevAnthroVals[k];
        if (a !== null && a !== undefined && b !== null && b !== undefined) deltas[k] = round(a - b, d);
      }
    }
    const out = { ...r, computed: { ...c, deltas } };
    prevAnthroVals = c.values;
    return out;
  });

  const findAnthro = (date) => {
    if (!enrichedAnthro.length) return null;
    const exactOrBefore = [...enrichedAnthro].reverse().find((r) => r.date <= date);
    return exactOrBefore || enrichedAnthro[0];
  };
  const latestAnthro = enrichedAnthro.length ? enrichedAnthro[enrichedAnthro.length - 1] : null;

  const enrichedPerf = perf.map((r, i) => {
    const refAnthro = findAnthro(r.date) || latestAnthro;
    const c = computePerf(profile, r, refAnthro?.computed?.values);
    const deltas = {};
    if (i > 0) {
      const prev = perf[i - 1].__computed;
      if (prev) {
        for (const [k, d] of [['vo2max', 1], ['jumpCm', 1], ['plankS', 1], ['sitReachCm', 1], ['sprint20s', 2], ['handgripKg', 1]]) {
          const a = c.values[k], b = prev.values[k];
          if (a !== null && a !== undefined && b !== null && b !== undefined) deltas[k] = round(a - b, d);
        }
        for (const cur of c.values.oneRm || []) {
          const old = (prev.values.oneRm || []).find((e) => (e.exercise || '').toLowerCase() === (cur.exercise || '').toLowerCase());
          if (old && cur.avg && old.avg) deltas[`rm:${cur.exercise}`] = round(cur.avg - old.avg, 1);
        }
      }
    }
    r.__computed = c;
    return { ...r, computed: { ...c, deltas } };
  });
  for (const r of enrichedPerf) delete r.__computed;

  const enrichedNutrition = nutrition.map((r) => {
    const refAnthro = findAnthro(r.date) || latestAnthro;
    const c = computeNutrition(profile, r, refAnthro?.computed ?? null);
    return { ...r, computed: c };
  });

  const screener = computeScreener(state.screener);
  return {
    profile, screener: state.screener, screenerFlags: screener.flags,
    anthro: enrichedAnthro, perf: enrichedPerf, nutrition: enrichedNutrition, intakeLogs: state.intakeLogs,
    chat: state.chat, updatedAt: state.updatedAt
  };
}

// ───────────────────────── validation ─────────────────────────
function bad(message) { const e = new Error(message); e.status = 400; return e; }
const cleanStr = (v, max = 200) => String(v ?? '').slice(0, max).trim();
const numOrNull = (v, min, max, label) => {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${label}: valor fuera de rango (${min}–${max}).`);
  return n;
};
const dateOrToday = (v) => {
  const s = cleanStr(v, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T00:00:00`).getTime())) return s;
  return new Date().toISOString().slice(0, 10);
};

function validateProfile(body, prev) {
  const p = { ...prev };
  if (body.name !== undefined) p.name = cleanStr(body.name, 80) || 'Atleta';
  if (body.birthDate !== undefined) {
    const s = cleanStr(body.birthDate, 10);
    if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad('Fecha de nacimiento inválida (AAAA-MM-DD).');
    p.birthDate = s;
  }
  if (body.sex !== undefined) {
    if (!['M', 'F', ''].includes(body.sex)) throw bad('Sexo biológico inválido.');
    p.sex = body.sex;
  }
  if (body.heightCm !== undefined) {
    const h = numOrNull(body.heightCm, 100, 250, 'Altura');
    if (h !== null && prev.heightCm && Math.abs(h - prev.heightCm) > 10) throw bad('Altura fuera de rango razonable (cambia >10 cm).');
    p.heightCm = h;
  }
  if (body.activityFactor !== undefined) {
    const f = Number(body.activityFactor);
    if (![1.2, 1.375, 1.55, 1.725, 1.9].includes(f)) throw bad('Factor de actividad inválido.');
    p.activityFactor = f;
  }
  if (body.goal !== undefined) {
    if (!['recomp', 'deficit', 'maintenance', 'surplus'].includes(body.goal)) throw bad('Objetivo inválido.');
    p.goal = body.goal;
  }
  if (body.daysPerWeek !== undefined) p.daysPerWeek = numOrNull(body.daysPerWeek, 0, 7, 'Días/semana');
  if (body.trainingVolume !== undefined) {
    if (!['light', 'moderate', 'high', 'veryHigh'].includes(body.trainingVolume)) throw bad('Volumen de entrenamiento inválido.');
    p.trainingVolume = body.trainingVolume;
  }
  if (body.notes !== undefined) p.notes = cleanStr(body.notes, 600);
  return p;
}

const REDS_KEYS = ['amenorrea', 'libido', 'insomnio', 'frio', 'fcReposo', 'lesiones', 'animo', 'atracones', 'rendimiento', 'mareos'];
function validateScreener(body, prev) {
  const s = { ...prev, pain: { ...(prev.pain || {}) }, reds: {} };
  if (body.parq !== undefined) {
    if (!Array.isArray(body.parq) || body.parq.length !== 7) throw bad('PAR-Q+ debe tener 7 respuestas.');
    s.parq = body.parq.map((v) => (v === true ? true : v === false ? false : null));
  }
  if (body.reds !== undefined && body.reds && typeof body.reds === 'object') {
    for (const k of REDS_KEYS) if (body.reds[k] === true) s.reds[k] = true;
  } else if (prev.reds) {
    s.reds = { ...prev.reds };
  }
  if (body.pain !== undefined) {
    const lvl = numOrNull(body.pain?.level, 0, 10, 'Dolor');
    s.pain = { level: lvl, note: cleanStr(body.pain?.note, 300) };
  }
  s.updatedAt = new Date().toISOString();
  return s;
}

const SF_LIMITS = [['biceps', 'Bíceps'], ['triceps', 'Tríceps'], ['subscapular', 'Subescapular'], ['iliacCrest', 'Cresta ilíaca'], ['supraspinale', 'Supraespinal'], ['abdominal', 'Abdominal'], ['thigh', 'Muslo anterior'], ['medialCalf', 'Pantorrilla medial'], ['chest', 'Pectoral'], ['midaxillary', 'Axila media']];
function validateAnthro(body) {
  const rec = { date: dateOrToday(body.date), note: cleanStr(body.note, 400) };
  rec.weightKg = numOrNull(body.weightKg, 20, 400, 'Peso');
  rec.heightCm = numOrNull(body.heightCm, 100, 250, 'Talla');
  rec.waistCm = numOrNull(body.waistCm, 30, 250, 'Cintura');
  rec.hipCm = numOrNull(body.hipCm, 40, 250, 'Cadera');
  rec.neckCm = numOrNull(body.neckCm, 20, 80, 'Cuello');
  rec.chestCm = numOrNull(body.chestCm, 40, 200, 'Pecho');
  rec.armRelaxedCm = numOrNull(body.armRelaxedCm, 10, 80, 'Brazo relajado');
  rec.armContractedCm = numOrNull(body.armContractedCm, 10, 80, 'Brazo contraído');
  rec.thighCm = numOrNull(body.thighCm, 20, 120, 'Muslo');
  rec.calfCm = numOrNull(body.calfCm, 15, 80, 'Pantorrilla');
  rec.skinfolds = {};
  for (const [k, label] of SF_LIMITS) {
    const v = numOrNull(body.skinfolds?.[k], 1, 80, `Pliegue ${label}`);
    if (v !== null) rec.skinfolds[k] = v;
  }
  rec.breadths = {
    humerus: numOrNull(body.breadths?.humerus, 3, 20, 'Diámetro húmero'),
    femur: numOrNull(body.breadths?.femur, 4, 25, 'Diámetro fémur')
  };
  if (rec.skinfolds.thigh === undefined) delete rec.skinfolds.thigh;
  return rec;
}

function validatePerf(body) {
  const rec = { date: dateOrToday(body.date), note: cleanStr(body.note, 400) };
  rec.cooperM = numOrNull(body.cooperM, 500, 6000, 'Cooper 12 min');
  rec.navetteLevel = numOrNull(body.navetteLevel, 1, 30, 'Navette nivel');
  rec.navetteShuttles = numOrNull(body.navetteShuttles, 0, 30, 'Navette tramos');
  rec.yoyoM = numOrNull(body.yoyoM, 40, 5000, 'Yo-Yo IR1');
  rec.labVo2max = numOrNull(body.labVo2max, 10, 100, 'VO2máx laboratorio');
  rec.oneRm = [];
  if (Array.isArray(body.oneRm)) {
    for (const e of body.oneRm.slice(0, 12)) {
      const exercise = cleanStr(e?.exercise, 40);
      const weightKg = numOrNull(e?.weightKg, 1, 600, `1RM ${exercise || 'ejercicio'} peso`);
      const reps = numOrNull(e?.reps, 1, 15, `1RM ${exercise || 'ejercicio'} reps`);
      if (exercise && weightKg && reps) rec.oneRm.push({ exercise, weightKg, reps });
    }
  }
  rec.handgripKg = numOrNull(body.handgripKg, 5, 120, 'Prensión');
  rec.jumpCm = numOrNull(body.jumpCm, 5, 150, 'Salto');
  rec.sprint10s = numOrNull(body.sprint10s, 1, 20, 'Sprint 10 m');
  rec.sprint20s = numOrNull(body.sprint20s, 1, 20, 'Sprint 20 m');
  rec.sprint40s = numOrNull(body.sprint40s, 1, 30, 'Sprint 40 m');
  rec.agilityIllinoisS = numOrNull(body.agilityIllinoisS, 5, 60, 'Illinois');
  rec.sitReachCm = numOrNull(body.sitReachCm, -30, 60, 'Sit and reach');
  rec.plankS = numOrNull(body.plankS, 5, 3600, 'Plancha');
  rec.restingHr = numOrNull(body.restingHr, 30, 120, 'FC reposo');
  rec.maxHrObs = numOrNull(body.maxHrObs, 120, 230, 'FC máx observada');
  return rec;
}

function validateNutrition(body) {
  const rec = { date: dateOrToday(body.date), note: cleanStr(body.note, 400) };
  const goal = body.goal;
  if (!['recomp', 'deficit', 'maintenance', 'surplus'].includes(goal)) throw bad('Objetivo inválido.');
  rec.goal = goal;
  rec.adjustPct = numOrNull(body.adjustPct, 0, 60, 'Ajuste %');
  const f = Number(body.activityFactor);
  if (![1.2, 1.375, 1.55, 1.725, 1.9].includes(f)) throw bad('Factor de actividad inválido.');
  rec.activityFactor = f;
  rec.intakeKcal = numOrNull(body.intakeKcal, 500, 8000, 'Ingesta promedio');
  rec.weightChangeKg = numOrNull(body.weightChangeKg, -30, 30, 'Cambio de peso');
  rec.weightChangeDays = numOrNull(body.weightChangeDays, 0, 120, 'Días del cambio');
  rec.proteinGkg = numOrNull(body.proteinGkg, 0.8, 4.5, 'Proteína g/kg');
  rec.fatGkg = numOrNull(body.fatGkg, 0.2, 2, 'Grasa g/kg');
  if (!['light', 'moderate', 'high', 'veryHigh'].includes(body.trainingVolume)) throw bad('Volumen de entrenamiento inválido.');
  rec.trainingVolume = body.trainingVolume;
  rec.exerciseKcal = numOrNull(body.exerciseKcal, 0, 4000, 'Gasto del ejercicio');
  rec.fiberG = numOrNull(body.fiberG, 0, 100, 'Fibra');
  return rec;
}

function validateIntake(body) {
  const rec = { date: dateOrToday(body.date), note: cleanStr(body.note, 200) };
  rec.kcal = numOrNull(body.kcal, 300, 10000, 'Calorías');
  rec.proteinG = numOrNull(body.proteinG, 0, 500, 'Proteína');
  rec.carbsG = numOrNull(body.carbsG, 0, 1200, 'Carbohidratos');
  rec.fatG = numOrNull(body.fatG, 0, 400, 'Grasa');
  rec.waterMl = numOrNull(body.waterMl, 0, 10000, 'Agua');
  rec.weightKg = numOrNull(body.weightKg, 20, 400, 'Peso');
  rec.adherencePct = numOrNull(body.adherencePct, 0, 100, 'Adherencia');
  return rec;
}

// ───────────────────────── agent ─────────────────────────
function agentErrorMessage(code, fallback) {
  switch (code) {
    case 'PERMISSION_DENIED': return 'El permiso para usar el agente está denegado. Podés habilitarlo en los detalles del plugin (Permisos → Agente).';
    case 'APPROVAL_REQUIRED': return 'El permiso del agente necesita que la Mini App esté abierta: reintentá con la página visible.';
    case 'NOT_PERMITTED': return 'La Mini App no tiene declarado el permiso de agente: revisá el manifiesto.';
    case 'AGENT_UNAVAILABLE': return 'El agente está ocupado o no disponible ahora. Probá de nuevo en unos segundos.';
    case 'AGENT_OUTCOME_UNKNOWN': return 'No se pudo confirmar si el agente terminó. Revisá la conversación antes de reintentar.';
    case 'SESSION_NOT_FOUND': return 'La conversación anterior ya no existe. Iniciá una nueva.';
    case 'REQUEST_CANCELLED': return 'La solicitud fue cancelada.';
    default: return fallback || 'No se pudo completar la llamada al agente.';
  }
}

async function resolveAgentArgs(context) {
  try {
    const list = await context.agent.list();
    const names = (list?.agents || []).map((a) => a.name);
    if (names.includes(AGENT_NAME)) return { agent: AGENT_NAME };
  } catch { /* list no disponible: se usa el agente principal */ }
  return {};
}

async function runAgent(context, text, sessionId) {
  const agent = context.agent;
  if (!agent) throw Object.assign(new Error('agent_unavailable'), { code: 'AGENT_UNAVAILABLE' });
  if (!sessionId) {
    const agentArgs = await resolveAgentArgs(context);
    return agent.run({ ...agentArgs, text });
  }
  return agent.run({ sessionId, text, whenBusy: 'queue' });
}

function summarizeForAgent(state, enriched) {
  const p = state.profile;
  const latestAnthro = enriched.anthro[enriched.anthro.length - 1] || null;
  const latestPerf = enriched.perf[enriched.perf.length - 1] || null;
  const latestNut = enriched.nutrition[enriched.nutrition.length - 1] || null;
  const logs = state.intakeLogs.slice(-14);
  const avg = (arr, k) => { const vals = arr.map((r) => toNum(r[k])).filter((v) => v !== null); return vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, 1) : null; };
  const out = {
    perfil: { nombre: p.name, edad: ageFrom(p.birthDate), sexo: p.sex === 'M' ? 'hombre' : p.sex === 'F' ? 'mujer' : null, fechaNacimiento: p.birthDate || null, alturaCm: p.heightCm, factorActividad: p.activityFactor, objetivo: p.goal, diasEntrenamiento: p.daysPerWeek, volumenEntrenamiento: p.trainingVolume, notas: p.notes || undefined },
    tamizaje: { parqRespuestasAfirmativas: enriched.screenerFlags.length ? (state.screener.parq || []).map((v, i) => v === true ? i + 1 : null).filter(Boolean) : [], redsMarcados: Object.entries(state.screener.reds || {}).filter(([, v]) => v).map(([k]) => k), dolor: state.screener.pain || null },
    banderasCalculadas: [...enriched.screenerFlags, ...(latestAnthro?.computed?.flags || []), ...(latestNut?.computed?.flags || [])].map((f) => f.text),
    ultimaAntropometria: latestAnthro ? { fecha: latestAnthro.date, ingresado: { pesoKg: latestAnthro.weightKg, tallaCm: latestAnthro.heightCm, cinturaCm: latestAnthro.waistCm, caderaCm: latestAnthro.hipCm, cuelloCm: latestAnthro.neckCm, brazoContraidoCm: latestAnthro.armContractedCm, pantorrillaCm: latestAnthro.calfCm, plieguesMm: latestAnthro.skinfolds, diametrosCm: latestAnthro.breadths }, calculado: latestAnthro.computed.values, metodos: Object.fromEntries(Object.entries(latestAnthro.computed.methods).map(([k, v]) => [k, { pct: v.pct, sum: v.sum }])), somatotipo: latestAnthro.computed.somatotype, deltasVsAnterior: latestAnthro.computed.deltas } : null,
    ultimoRendimiento: latestPerf ? { fecha: latestPerf.date, ingresado: { cooperM: latestPerf.cooperM, navette: latestPerf.navetteLevel ? `${latestPerf.navetteLevel}-${latestPerf.navetteShuttles ?? 0}` : null, yoyoM: latestPerf.yoyoM, vo2Lab: latestPerf.labVo2max, oneRm: latestPerf.oneRm, prensionKg: latestPerf.handgripKg, saltoCm: latestPerf.jumpCm, sprintsS: { m10: latestPerf.sprint10s, m20: latestPerf.sprint20s, m40: latestPerf.sprint40s }, illinoisS: latestPerf.agilityIllinoisS, sitReachCm: latestPerf.sitReachCm, planchaS: latestPerf.plankS, fcReposo: latestPerf.restingHr, fcMaxObs: latestPerf.maxHrObs }, calculado: latestPerf.computed.values, deltasVsAnterior: latestPerf.computed.deltas } : null,
    ultimaNutricion: latestNut ? { fecha: latestNut.date, ingresado: { objetivo: latestNut.goal, ajustePct: latestNut.adjustPct, factorActividad: latestNut.activityFactor, ingestaPromedioKcal: latestNut.intakeKcal, cambioPesoKg: latestNut.weightChangeKg, diasCambio: latestNut.weightChangeDays, proteinaGkg: latestNut.proteinGkg, grasaGkg: latestNut.fatGkg, volumen: latestNut.trainingVolume, gastoEjercicioKcal: latestNut.exerciseKcal }, calculado: latestNut.computed.values, banderas: (latestNut.computed.flags || []).map((f) => f.text) } : null,
    seguimiento14d: logs.length ? { registros: logs.length, promedioPesoKg: avg(logs, 'weightKg'), promedioKcal: avg(logs, 'kcal'), promedioProteinaG: avg(logs, 'proteinG'), promedioCarbsG: avg(logs, 'carbsG'), promedioGrasaG: avg(logs, 'fatG'), promedioAdherenciaPct: avg(logs, 'adherencePct'), promedioAguaMl: avg(logs, 'waterMl') } : null,
    historial: { antropometrias: enriched.anthro.map((r) => ({ fecha: r.date, pesoKg: r.weightKg, grasaPct: r.computed.values.bodyFatPct, cinturaCm: r.waistCm })), rendimiento: enriched.perf.map((r) => ({ fecha: r.date, vo2max: r.computed.values.vo2max, saltoCm: r.computed.values.jumpCm })) }
  };
  if (!latestAnthro && !latestPerf && !latestNut && !logs.length) out.aviso = 'Todavía no hay mediciones cargadas.';
  return out;
}

function buildAnalysisPrompt(state, enriched, question) {
  const summary = summarizeForAgent(state, enriched);
  const head = '[MiniApp mediciones-deportologia] ';
  const format = 'FORMATO DEL INFORME (Markdown, español rioplatense, directo, sin signos de exclamación ni emojis, máximo 450 palabras):\n## Lectura\n2–3 frases con la conclusión principal y la comparación con la medición anterior.\n## Números clave\n| Métrica | Valor | Referencia | Fuente / certeza |\n|---|---|---|---|\n## Prioridades\n3–5 acciones concretas y medibles, ordenadas por impacto.\n## Alertas de seguridad\nSolo si hay bandera (REDs, PAR-Q+, dolor, déficit >25%, proteína <1,6 g/kg); si no, "Sin banderas rojas con los datos aportados".\n## Qué falta medir\nDatos que faltan para el próximo cálculo.\nReglas: toda cifra numérica lleva fuente y nivel de certeza (Fuerte / Moderada / Débil); usá los valores calculados del contexto sin recalcular distinto; déficit máximo 25% del TDEE, proteína ≥1,6 g/kg, grasa ≥0,5 g/kg; energía disponible <30 kcal/kg de masa magra/día es bandera de REDs (cortar déficit y derivar a médico); no diagnosticar ni prescribir; si falta un dato, decilo en "Qué falta medir" en vez de inventarlo.';
  const tail = question
    ? `\n\nPregunta del usuario: "${question}"\n\nRespondé la pregunta puntual usando el contexto de arriba. Si ya diste un informe en esta conversación, no lo repitas: ampliá o corregí lo que corresponde. Seguí el formato y las reglas de estilo indicadas más arriba, sin usar herramientas ni hacer preguntas de cuestionario.`
    : `\n\nTAREA: Analizá las últimas mediciones del usuario. Usá exclusivamente este contexto y no uses herramientas ni hagas preguntas de cuestionario: si falta un dato, decilo en "Qué falta medir".\n\n${format}`;
  return `${head}Contexto de las mediciones (JSON):\n${JSON.stringify(summary, null, 2)}${tail}`;
}

// ───────────────────────── http helpers ─────────────────────────
function sendJson(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(body);
}
async function sendFile(response, file, type) {
  try {
    const data = await readFile(file);
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    response.end(data);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
  }
}
function readJson(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(bad('Cuerpo demasiado grande.')); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(bad('JSON inválido.')); }
    });
    request.on('error', reject);
  });
}
function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => { server.off('error', onError); resolve(); });
  });
}
