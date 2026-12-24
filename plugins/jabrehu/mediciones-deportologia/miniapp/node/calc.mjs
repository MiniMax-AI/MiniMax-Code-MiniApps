// Cálculos de deportología y nutrición. Sin dependencias externas.

const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const round = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

const SF_KEYS = ['biceps', 'triceps', 'subscapular', 'iliacCrest', 'supraspinale', 'abdominal', 'thigh', 'medialCalf', 'chest', 'midaxillary'];
const SF_LABELS = {
  biceps: 'Bíceps', triceps: 'Tríceps', subscapular: 'Subescapular', iliacCrest: 'Cresta ilíaca',
  supraspinale: 'Supraespinal', abdominal: 'Abdominal', thigh: 'Muslo anterior', medialCalf: 'Pantorrilla medial',
  chest: 'Pectoral (JP)', midaxillary: 'Axila media (JP)'
};

const safeSf = (rec) => {
  const sf = {};
  for (const k of SF_KEYS) {
    const v = toNum(rec?.skinfolds?.[k]);
    if (v !== null && v > 0) sf[k] = v;
  }
  return sf;
};
const sumOf = (sf, keys) => (keys.every((k) => sf[k] !== undefined) ? keys.reduce((a, k) => a + sf[k], 0) : null);

const DW_TABLE = {
  M: { '17-19': [1.1620, 0.0630], '20-29': [1.1631, 0.0632], '30-39': [1.1422, 0.0544], '40-49': [1.1620, 0.0700], '50+': [1.1715, 0.0779] },
  F: { '17-19': [1.1549, 0.0678], '20-29': [1.1599, 0.0717], '30-39': [1.1423, 0.0632], '40-49': [1.1333, 0.0612], '50+': [1.1339, 0.0645] }
};
const dwBucket = (age) => {
  if (age === null) return null;
  if (age < 20) return '17-19';
  if (age < 30) return '20-29';
  if (age < 40) return '30-39';
  if (age < 50) return '40-49';
  return '50+';
};

export function ageFrom(birthDate, atDate) {
  if (!birthDate) return null;
  const b = new Date(`${birthDate}T00:00:00`);
  const d = atDate ? new Date(`${atDate}T00:00:00`) : new Date();
  if (Number.isNaN(b.getTime()) || Number.isNaN(d.getTime())) return null;
  let age = d.getFullYear() - b.getFullYear();
  const m = d.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && d.getDate() < b.getDate())) age--;
  return age >= 0 && age < 130 ? age : null;
}

const siri = (D) => (D ? 495 / D - 450 : null);
const brozek = (D) => (D ? 457 / D - 414.2 : null);

const BMC_CLASSES = [
  [18.5, 'Bajo peso'], [25, 'Normopeso'], [30, 'Sobrepeso'], [Infinity, 'Obesidad']
];
function bmiClass(bmi) {
  if (bmi === null) return null;
  for (const [limit, label] of BMC_CLASSES) if (bmi < limit) return label;
  return null;
}
function bodyFatLabel(pct, sex) {
  if (pct === null) return null;
  if (sex === 'F') {
    if (pct < 14) return 'Esencial'; if (pct <= 20) return 'Atlético'; if (pct <= 24) return 'Fitness';
    if (pct <= 31) return 'Promedio'; return 'Obeso (referencia ACE)';
  }
  if (pct < 6) return 'Esencial'; if (pct <= 13) return 'Atlético'; if (pct <= 17) return 'Fitness';
  if (pct <= 24) return 'Promedio'; return 'Obeso (referencia ACE)';
}

/**
 * Antropometría + composición corporal. Devuelve { values, methods, somatotype, deltas, flags }.
 */
export function computeAnthro(profile, rec) {
  const w = toNum(rec?.weightKg);
  const h = toNum(rec?.heightCm) ?? toNum(profile?.heightCm);
  const age = ageFrom(profile?.birthDate, rec?.date);
  const sex = profile?.sex === 'F' ? 'F' : profile?.sex === 'M' ? 'M' : null;
  const waist = toNum(rec?.waistCm);
  const hip = toNum(rec?.hipCm);
  const neck = toNum(rec?.neckCm);
  const sf = safeSf(rec);

  const bmi = w && h ? w / (h / 100) ** 2 : null;
  const whtr = waist && h ? waist / h : null;
  const whr = waist && hip ? waist / hip : null;

  const methods = {};
  const s4dw = sumOf(sf, ['biceps', 'triceps', 'subscapular', 'supraspinale']);
  if (s4dw && age !== null && sex) {
    const bucket = dwBucket(age);
    const [a, b] = DW_TABLE[sex][bucket];
    const D = a - b * Math.log10(s4dw);
    methods.durninWomersley = { label: 'Durnin–Womersley 4 sitios', sum: round(s4dw), density: round(D, 4), pct: round(siri(D)), note: `Siri · ${sex === 'M' ? 'hombre' : 'mujer'} ${bucket} años` };
  }
  if (age !== null && sex) {
    if (sex === 'M') {
      const s3 = sumOf(sf, ['chest', 'abdominal', 'thigh']);
      if (s3) {
        const D = 1.10938 - 0.0008267 * s3 + 0.0000016 * s3 ** 2 - 0.0002574 * age;
        methods.jacksonPollock3 = { label: 'Jackson–Pollock 3 sitios (H)', sum: round(s3), density: round(D, 4), pct: round(siri(D)), note: 'Siri · pectoral, abdominal, muslo' };
      }
    } else {
      const s3 = sumOf(sf, ['triceps', 'supraspinale', 'thigh']);
      if (s3) {
        const D = 1.0994921 - 0.0009929 * s3 + 0.0000023 * s3 ** 2 - 0.0001392 * age;
        methods.jacksonPollock3 = { label: 'Jackson–Pollock 3 sitios (M)', sum: round(s3), density: round(D, 4), pct: round(siri(D)), note: 'Siri · tríceps, suprailíaco, muslo' };
      }
    }
    const s7 = sumOf(sf, ['chest', 'midaxillary', 'triceps', 'subscapular', 'abdominal', 'supraspinale', 'thigh']);
    if (s7) {
      const D = sex === 'M'
        ? 1.112 - 0.00043499 * s7 + 0.00000055 * s7 ** 2 - 0.00028826 * age
        : 1.097 - 0.00046971 * s7 + 0.00000056 * s7 ** 2 - 0.00012828 * age;
      methods.jacksonPollock7 = { label: 'Jackson–Pollock 7 sitios', sum: round(s7), density: round(D, 4), pct: round(siri(D)), note: 'Siri · 7 sitios' };
    }
  }
  if (waist && neck && h && sex) {
    let pct = null;
    if (sex === 'M' && waist - neck > 0) {
      pct = 495 / (1.0324 - 0.19077 * Math.log10(waist - neck) + 0.15456 * Math.log10(h)) - 450;
    } else if (sex === 'F' && hip && waist + hip - neck > 0) {
      pct = 495 / (1.29579 - 0.35004 * Math.log10(waist + hip - neck) + 0.22100 * Math.log10(h)) - 450;
    }
    if (pct !== null && pct > 0 && pct < 70) methods.navy = { label: 'Método Navy (Marina de EE. UU.)', pct: round(pct), note: 'cintura, cuello' + (sex === 'F' ? ' y cadera' : '') + ' · ±3–5 puntos' };
  }

  // Método principal: JP7 → JP3 → Durnin-Womersley → Navy
  let primary = null;
  for (const key of ['jacksonPollock7', 'jacksonPollock3', 'durninWomersley', 'navy']) {
    if (methods[key]) { primary = { key, ...methods[key] }; break; }
  }
  const bodyFatPct = primary ? primary.pct : null;
  const fatMassKg = bodyFatPct !== null && w ? (w * bodyFatPct) / 100 : null;
  const leanMassKg = fatMassKg !== null && w ? w - fatMassKg : null;

  // Somatotipo Heath-Carter
  let somatotype = null;
  const tri = sf.triceps, sub = sf.subscapular, sup = sf.supraspinale;
  const hum = toNum(rec?.breadths?.humerus), fem = toNum(rec?.breadths?.femur);
  const arm = toNum(rec?.armContractedCm), calf = toNum(rec?.calfCm);
  if (tri && sub && sup && h && w) {
    const X = (tri + sub + sup) * (170.18 / h);
    const endo = -0.7182 + 0.1451 * X - 0.00068 * X ** 2 + 0.0000014 * X ** 3;
    let meso = null;
    if (hum && fem && arm && calf) {
      const armCorr = arm - tri / 10;
      const calfCorr = sf.medialCalf ? calf - sf.medialCalf / 10 : null;
      if (calfCorr !== null) meso = 0.858 * hum + 0.601 * fem + 0.188 * armCorr + 0.161 * calfCorr - 0.131 * h + 4.5;
    }
    const hwr = h / Math.cbrt(w);
    const ecto = hwr >= 40.75 ? 0.732 * hwr - 28.58 : hwr >= 38.25 ? 0.463 * hwr - 17.63 : 0.1;
    somatotype = { endomorphy: round(endo), mesomorphy: round(meso), ectomorphy: round(ecto), hwr: round(hwr, 2), complete: meso !== null };
  }

  const flags = [];
  if (sex && bodyFatPct !== null) {
    const high = (sex === 'M' && bodyFatPct > 25) || (sex === 'F' && bodyFatPct > 32);
    if (high) flags.push({ level: 'warn', text: 'Porcentaje de grasa por encima de la referencia ACE: calcular proteína sobre peso objetivo o masa magra, no sobre el peso total (ver agente).' });
  }

  return {
    values: {
      weightKg: w, heightCm: h, age, sex, bmi: round(bmi), bmiClass: bmiClass(bmi),
      whtr: round(whtr, 2), whr: round(whr, 2), bodyFatPct: round(bodyFatPct),
      bodyFatLabel: bodyFatLabel(bodyFatPct, sex), fatMassKg: round(fatMassKg), leanMassKg: round(leanMassKg),
      primaryMethod: primary ? primary.label : null, primaryKey: primary ? primary.key : null,
      bmiNote: null, waistCm: waist, hipCm: hip, neckCm: neck, skinfoldsSum: round(Object.values(sf).reduce((a, b) => a + b, 0), 1)
    },
    methods,
    somatotype,
    flags
  };
}

function delta(cur, prev, keys = {}) {
  const out = {};
  if (!prev) return out;
  for (const [label, key] of Object.entries(keys)) {
    if (cur[key] !== null && cur[key] !== undefined && prev[key] !== null && prev[key] !== undefined) {
      out[label] = round(cur[key] - prev[key], key.includes('Kg') ? 2 : 1);
    }
  }
  return out;
}

/**
 * Rendimiento: VO2máx, 1RM estimado, potencia de salto, zonas de FC.
 */
export function computePerf(profile, rec, latestAnthroValues) {
  const age = ageFrom(profile?.birthDate, rec?.date);
  const weight = toNum(latestAnthroValues?.weightKg);
  const cooperKm = toNum(rec?.cooperM) ? toNum(rec?.cooperM) / 1000 : null;
  const cooperVo2 = cooperKm ? 22.351 * cooperKm - 11.288 : null;
  let navetteVo2 = null;
  const L = toNum(rec?.navetteLevel), S = toNum(rec?.navetteShuttles);
  if (L && L >= 1 && S !== null && S >= 0) navetteVo2 = 3.46 * (L + S / (0.4325 * L + 7.0048)) + 12.2;
  const yoyoM = toNum(rec?.yoyoM);
  const yoyoVo2 = yoyoM ? 0.0084 * yoyoM + 36.4 : null;
  const lab = toNum(rec?.labVo2max);
  const vo2max = lab ?? cooperVo2 ?? navetteVo2 ?? yoyoVo2;
  const vo2maxSource = lab !== null ? 'Espirometría (laboratorio)' : cooperVo2 !== null ? 'Cooper 12 min (estimado, ±10–15%)' : navetteVo2 !== null ? 'Navette 20 m / Léger–Ramsbottom (estimado, ±10–15%)' : yoyoVo2 !== null ? 'Yo-Yo IR1 (estimado, ±10–15%)' : null;

  const oneRm = Array.isArray(rec?.oneRm) ? rec.oneRm.map((e) => {
    const w = toNum(e?.weightKg), reps = toNum(e?.reps);
    if (!w || !reps || reps < 1 || reps > 15) return { exercise: e?.exercise || '', weightKg: w, reps, epley: null, brzycki: null, avg: null, warning: 'Válido para 1–10 reps (mejor 3–5).' };
    const epley = reps === 1 ? w : w * (1 + reps / 30);
    const brzycki = reps === 1 ? w : (w * 36) / (37 - reps);
    return { exercise: e?.exercise || '', weightKg: w, reps, epley: round(epley), brzycki: round(brzycki), avg: round((epley + brzycki) / 2), warning: reps > 10 ? 'Más de 10 reps: estimación poco fiable.' : null };
  }).filter((e) => e.exercise) : [];

  const jumpCm = toNum(rec?.jumpCm);
  let jumpPowerW = null, jumpPowerRel = null;
  if (jumpCm && weight) { jumpPowerW = 60.7 * jumpCm + 45.3 * weight - 2055; jumpPowerRel = jumpPowerW / weight; }

  let hrMax = null, hrMaxSource = null;
  const obs = toNum(rec?.maxHrObs);
  if (obs) { hrMax = obs; hrMaxSource = 'FCmáx observada'; }
  else if (age !== null) { hrMax = 208 - 0.7 * age; hrMaxSource = 'Tanaka (208 − 0,7 × edad)'; }
  const hrRest = toNum(rec?.restingHr);
  const zones = [];
  if (hrMax && hrRest) {
    for (const [lo, hi, name] of [[50, 60, 'Z1 · Recuperación'], [60, 70, 'Z2 · Base aeróbica'], [70, 80, 'Z3 · Tempo'], [80, 90, 'Z4 · Umbral'], [90, 100, 'Z5 · VO2máx / HIIT']]) {
      zones.push({ name, lo: Math.round(((hrMax - hrRest) * lo) / 100 + hrRest), hi: Math.round(((hrMax - hrRest) * hi) / 100 + hrRest) });
    }
  }

  return {
    values: {
      vo2max: round(vo2max), vo2maxSource,
      vo2Cooper: round(cooperVo2), vo2Navette: round(navetteVo2), vo2Yoyo: round(yoyoVo2),
      oneRm, handgripKg: toNum(rec?.handgripKg),
      jumpCm, jumpPowerW: round(jumpPowerW), jumpPowerRel: round(jumpPowerRel, 1),
      sprint10s: toNum(rec?.sprint10s), sprint20s: toNum(rec?.sprint20s), sprint40s: toNum(rec?.sprint40s),
      agilityIllinoisS: toNum(rec?.agilityIllinoisS), sitReachCm: toNum(rec?.sitReachCm), plankS: toNum(rec?.plankS),
      restingHr: hrRest, hrMax: hrMax ? Math.round(hrMax) : null, hrMaxSource, zones
    },
    flags: []
  };
}

const ACTIVITY_FACTORS = { 1.2: 'Sedentario', 1.375: 'Ligero (1–3 días)', 1.55: 'Moderado (3–5 días)', 1.725: 'Alto (6–7 días o trabajo físico)', 1.9: 'Muy alto' };
const GOAL_LABELS = { recomp: 'Recomposición', deficit: 'Déficit (perder grasa)', maintenance: 'Mantenimiento', surplus: 'Superávit (ganar músculo)' };
const CARB_RANGES = { light: [3, 5, 'Actividad ligera (≤1 h/día)'], moderate: [5, 7, 'Moderada (~1 h/día)'], high: [6, 10, 'Alta (1–3 h/día)'], veryHigh: [8, 12, 'Muy alta (≥4–5 h/día)'] };

/**
 * Nutrición: TDEE, kcal objetivo, macros, fibra, agua, energía disponible.
 */
export function computeNutrition(profile, rec, latestAnthro) {
  const w = toNum(latestAnthro?.values?.weightKg);
  const h = toNum(profile?.heightCm);
  const age = ageFrom(profile?.birthDate, rec?.date ?? new Date().toISOString().slice(0, 10));
  const sex = profile?.sex === 'F' ? 'F' : profile?.sex === 'M' ? 'M' : null;
  const lean = toNum(latestAnthro?.values?.leanMassKg);
  const bodyFatPct = toNum(latestAnthro?.values?.bodyFatPct);
  const goal = rec?.goal || profile?.goal || 'recomp';
  const factor = toNum(rec?.activityFactor) ?? toNum(profile?.activityFactor) ?? 1.55;

  let bmrMifflin = null, bmrKatch = null;
  if (w && h && age !== null && sex) bmrMifflin = 10 * w + 6.25 * h - 5 * age + (sex === 'M' ? 5 : -161);
  if (lean) bmrKatch = 370 + 21.6 * lean;
  const tdeeMifflin = bmrMifflin ? bmrMifflin * factor : null;
  const tdeeKatch = bmrKatch ? bmrKatch * factor : null;

  const intakeKcal = toNum(rec?.intakeKcal);
  const dW = toNum(rec?.weightChangeKg);
  const dDays = toNum(rec?.weightChangeDays);
  let tdeeCalibrated = null;
  if (intakeKcal && dW !== null && dDays && dDays >= 7) tdeeCalibrated = intakeKcal - (dW * 7700) / dDays;

  const tdee = tdeeCalibrated ?? tdeeMifflin ?? tdeeKatch;
  const tdeeSource = tdeeCalibrated !== null ? 'Calibrado con ingesta y cambio de peso (2–3 semanas)' : tdeeMifflin !== null ? 'Mifflin-St Jeor × factor de actividad' : tdeeKatch !== null ? 'Katch-McArdle × factor de actividad' : null;

  const adjustPctRaw = toNum(rec?.adjustPct);
  const defaultPct = goal === 'deficit' ? 20 : goal === 'surplus' ? 10 : goal === 'recomp' ? 5 : 0;
  const deficitSide = goal === 'deficit' || goal === 'recomp';
  const adjustPct = adjustPctRaw !== null ? adjustPctRaw : defaultPct;
  let kcalTarget = null;
  if (tdee) {
    if (goal === 'deficit') kcalTarget = tdee * (1 - adjustPct / 100);
    else if (goal === 'surplus') kcalTarget = tdee * (1 + adjustPct / 100);
    else if (goal === 'recomp') kcalTarget = tdee * (1 - Math.min(adjustPct, 10) / 100);
    else kcalTarget = tdee;
  }

  const proteinRange = goal === 'deficit' ? [2.2, 3.0] : goal === 'recomp' ? [1.8, 2.2] : [1.6, 2.2];
  const proteinGkg = toNum(rec?.proteinGkg) ?? (goal === 'deficit' ? 2.4 : goal === 'recomp' ? 2.0 : 1.8);
  const fatGkg = toNum(rec?.fatGkg) ?? 0.8;
  const proteinG = w ? proteinGkg * w : null;
  const fatG = w ? fatGkg * w : null;
  let carbsG = null, carbsGkg = null;
  if (kcalTarget && proteinG && fatG) {
    carbsG = Math.max(0, (kcalTarget - proteinG * 4 - fatG * 9) / 4);
    carbsGkg = w ? carbsG / w : null;
  }
  const tvKey = rec?.trainingVolume || 'moderate';
  const carbRange = CARB_RANGES[tvKey] || CARB_RANGES.moderate;
  const fiberG = toNum(rec?.fiberG) ?? 30;
  const waterMl = w ? 35 * w : null;
  const exerciseKcal = toNum(rec?.exerciseKcal);
  const ea = intakeKcal && exerciseKcal !== null && lean ? (intakeKcal - exerciseKcal) / lean : null;

  const n1 = (v) => String(v).replace('.', ',');
  const flags = [];
  if (goal === 'deficit' && adjustPct > 25) flags.push({ level: 'danger', text: `Déficit de ${n1(adjustPct)}% supera el tope del 25% del TDEE: subilo a ≤25%.` });
  if (kcalTarget && bmrMifflin && kcalTarget < bmrMifflin) flags.push({ level: 'danger', text: 'Las kcal objetivo quedan por debajo del BMR estimado (Mifflin-St Jeor): no es sostenible, subí las calorías.' });
  if (proteinGkg < 1.6) flags.push({ level: 'warn', text: `Proteína ${n1(proteinGkg)} g/kg por debajo del piso de 1,6 g/kg/día.` });
  if (fatGkg < 0.5) flags.push({ level: 'warn', text: 'Grasa por debajo de 0,5 g/kg/día sostenido: subí a ≥0,5 g/kg.' });
  if (carbsGkg !== null && carbsGkg < carbRange[0]) flags.push({ level: 'info', text: `Carbohidratos ${n1(round(carbsGkg, 1))} g/kg por debajo del rango sugerido para tu volumen (${carbRange[0]}–${carbRange[1]} g/kg). Priorizá carbos si el rendimiento cae.` });
  if (ea !== null && ea < 30) flags.push({ level: 'danger', text: `Energía disponible ${n1(round(ea, 1))} kcal/kg MLG/día (<30): bandera de REDs. Cortar déficit y derivar a evaluación médica.` });
  if (sex && bodyFatPct !== null && ((sex === 'M' && bodyFatPct > 30) || (sex === 'F' && bodyFatPct > 40))) flags.push({ level: 'info', text: 'Grasa corporal alta: calcular la proteína sobre peso objetivo o masa magra (el agente lo ajusta).' });
  if (tdeeCalibrated !== null && tdeeMifflin !== null && Math.abs(tdeeCalibrated - tdeeMifflin) > 200) flags.push({ level: 'info', text: `La fórmula y el dato calibrado difieren >200 kcal (fórmula ${Math.round(tdeeMifflin)}, calibrado ${Math.round(tdeeCalibrated)}): manda el dato calibrado.` });

  return {
    values: {
      goal, goalLabel: GOAL_LABELS[goal] || goal, activityFactor: factor, activityLabel: ACTIVITY_FACTORS[factor] || String(factor),
      age, sex, weightKg: w, leanMassKg: lean, bodyFatPct,
      bmrMifflin: round(bmrMifflin), bmrKatch: round(bmrKatch), tdeeMifflin: round(tdeeMifflin), tdeeKatch: round(tdeeKatch),
      tdeeCalibrated: round(tdeeCalibrated), tdee: round(tdee), tdeeSource, adjustPct, kcalTarget: round(kcalTarget),
      proteinGkg, proteinG: round(proteinG), proteinRange, proteinPctKcal: kcalTarget && proteinG ? round((proteinG * 4 * 100) / kcalTarget) : null,
      fatGkg, fatG: round(fatG), fatRange: [0.5, 1.0], fatPctKcal: kcalTarget && fatG ? round((fatG * 9 * 100) / kcalTarget) : null,
      carbsG: round(carbsG), carbsGkg: round(carbsGkg, 2), carbRange, carbRangeLabel: carbRange[2],
      fiberG, waterMl: round(waterMl), intakeKcal, exerciseKcal, ea: round(ea),
      waterNote: '30–40 mL/kg/día · 5–7 mL/kg 4 h antes · 400–800 mL/h en ejercicio'
    },
    flags
  };
}

/**
 * Banderas del tamizaje (PAR-Q+, REDs, dolor).
 */
export function computeScreener(screener) {
  const flags = [];
  const parq = Array.isArray(screener?.parq) ? screener.parq : [];
  const parqYes = parq.map((v, i) => (v === true ? i + 1 : null)).filter(Boolean);
  if (parqYes.length) flags.push({ level: 'danger', text: `PAR-Q+: respuesta afirmativa en ${parqYes.join(', ')}. Evaluación profesional antes de ejercicio vigoroso o tests máximos.` });
  const reds = screener?.reds && typeof screener.reds === 'object' ? screener.reds : {};
  const redsOn = Object.entries(reds).filter(([, v]) => v === true).map(([k]) => k);
  if (redsOn.length) flags.push({ level: 'danger', text: `Señales de REDs marcadas (${redsOn.length}): cortar el déficit y derivar a médico/nutricionista clínico.` });
  const pain = toNum(screener?.pain?.level);
  if (pain !== null && pain >= 6) flags.push({ level: 'danger', text: `Dolor ${pain}/10: detener el ejercicio y derivar a evaluación médica.` });
  else if (pain !== null && pain >= 3) flags.push({ level: 'warn', text: `Dolor ${pain}/10: modificar el ejercicio (variante sin dolor), reducir carga y consultar si persiste >1 semana.` });
  return { flags, parqYes, redsOn };
}

export const LABELS = { SF_LABELS, ACTIVITY_FACTORS, GOAL_LABELS, CARB_RANGES };
export { toNum, round };
