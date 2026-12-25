/**
 * analyze.mjs — offline first-pass analysis for reverse-engineering samples.
 *
 * Pure JavaScript, no dependencies. Adapted from the operator's own Artex
 * analysis bench (MIT licensed) so the Mini App produces the same evidence
 * summary offline, before anything is sent to a Mind.
 */

const MAGIC_SIGNATURES = [
  { hex: '7f454c46', name: 'ELF executable' },
  { hex: '4d5a', name: 'DOS/PE executable (MZ)' },
  { hex: 'cafebabe', name: 'Java class / Mach-O fat' },
  { hex: 'feedface', name: 'Mach-O (32-bit)' },
  { hex: 'feedfacf', name: 'Mach-O (64-bit)' },
  { hex: '25504446', name: 'PDF document' },
  { hex: '504b0304', name: 'ZIP / Office Open XML' },
  { hex: '1f8b08', name: 'gzip stream' },
  { hex: '52617221', name: 'RAR archive' },
  { hex: '377abcaf271c', name: '7-Zip archive' },
  { hex: '47494638', name: 'GIF image' },
  { hex: '89504e47', name: 'PNG image' },
  { hex: 'ffd8ff', name: 'JPEG image' },
  { hex: '424d', name: 'BMP image' },
  { hex: '000001ba', name: 'MPEG program stream' },
  { hex: '0000001866747970', name: 'MP4 container' },
  { hex: '25215053', name: 'PostScript' },
  { hex: '4c5a4956', name: 'LZIV/LZIP variant' },
  { hex: 'edabeedb', name: 'Android sparse image' },
  { hex: '30373037303730', name: 'cpio/newc ASCII archive' },
];

export function shannonEntropy(bytes) {
  if (!bytes.length) return 0;
  const freq = new Array(256).fill(0);
  for (const b of bytes) freq[b]++;
  let h = 0;
  for (const f of freq) {
    if (!f) continue;
    const p = f / bytes.length;
    h -= p * Math.log2(p);
  }
  return Number(h.toFixed(3));
}

export function extractBytes(sample, kind) {
  if (kind === 'hex') {
    const cleaned = sample.replace(/0x/gi, ' ').replace(/[^0-9a-fA-F]/g, ' ');
    const tokens = cleaned.split(/\s+/).filter((t) => t.length);
    const bytes = [];
    for (const token of tokens) {
      if (token.length % 2 === 1) continue;
      for (let i = 0; i < token.length; i += 2) bytes.push(parseInt(token.slice(i, i + 2), 16));
    }
    return bytes;
  }
  if (kind === 'base64') {
    const b64 = sample.replace(/\s+/g, '');
    try {
      return Array.from(Buffer.from(b64, 'base64'));
    } catch {
      return [];
    }
  }
  return Array.from(Buffer.from(sample, 'utf8'));
}

export function printableStrings(bytes, minLen = 4) {
  const out = [];
  let current = '';
  for (const b of bytes) {
    if (b >= 32 && b <= 126) current += String.fromCharCode(b);
    else {
      if (current.length >= minLen) out.push(current);
      current = '';
    }
  }
  if (current.length >= minLen) out.push(current);
  return out;
}

function looksLikeBase64(text) {
  const t = text.replace(/\s+/g, '');
  return t.length > 16 && /^[A-Za-z0-9+/]+={0,2}$/.test(t) && t.length % 4 === 0;
}

function looksLikeHex(text) {
  const t = text.replace(/(0x|[\s,])/gi, '');
  return t.length >= 8 && t.length % 2 === 0 && /^[0-9a-f]+$/i.test(t);
}

export function analyzeSample(sample, kind) {
  const trimmed = (sample || '').trim();
  const result = {
    kind: kind || 'other',
    lengthBytes: Buffer.byteLength(trimmed, 'utf8'),
    flags: [],
    magic: null,
    entropy: null,
    byteHistogram: null,
    strings: [],
    hexPreview: null,
    base64Decoded: false,
    notes: [],
  };

  if (!trimmed) return result;

  const isHexLike = looksLikeHex(trimmed);
  const isBase64Like = looksLikeBase64(trimmed);
  if (isHexLike && kind !== 'hex' && !isBase64Like) result.flags.push('Input looks like a hex dump; try the "hex" kind.');
  if (isBase64Like && kind !== 'base64' && !isHexLike) result.flags.push('Input looks like base64; try the "base64" kind.');

  const bytes = extractBytes(trimmed, kind);
  result.entropy = shannonEntropy(bytes);
  result.hexPreview = bytes.slice(0, 64).map((b) => b.toString(16).padStart(2, '0')).join(' ');

  const head = bytes.slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  for (const sig of MAGIC_SIGNATURES) {
    if (head.startsWith(sig.hex)) {
      result.magic = sig.name;
      break;
    }
  }

  if (bytes.length) {
    const freq = {};
    for (const b of bytes) freq[b] = (freq[b] || 0) + 1;
    result.byteHistogram = Object.entries(freq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([byte, count]) => `0x${Number(byte).toString(16).padStart(2, '0')} (${count}x)`);
  }

  result.strings = printableStrings(bytes, 5).slice(0, 40);

  if (result.entropy !== null) {
    if (result.entropy > 7.5) result.notes.push('Very high entropy: compressed or encrypted content is likely.');
    else if (result.entropy < 1.5) result.notes.push('Very low entropy: highly repetitive data (padding, zeroes, structured records).');
    else result.notes.push(`Entropy ${result.entropy} bits/byte over ${bytes.length} decoded bytes.`);
  }
  if (result.magic) result.notes.push(`Leading bytes match a known file signature: ${result.magic}.`);
  if (kind === 'base64' && bytes.length) result.base64Decoded = true;

  const joined = result.strings.join(' ');
  if (/flag\{|ctf\{/i.test(joined)) result.notes.push('Strings contain a CTF flag pattern (flag{...}).');
  if (/https?:\/\//.test(joined)) result.notes.push('Embedded URLs found in strings.');
  if (/[A-Za-z]:\\Users\\/i.test(joined)) result.notes.push('Windows filesystem paths found in strings.');

  return result;
}

/** Structured prompt sent to the Mind when a case is submitted for review. */
export function buildAnalysisPrompt(caseRecord, analysis) {
  const sampleExcerpt = (caseRecord.sample || '').slice(0, 4000);
  const lines = [
    'Artex case review request. You are acting as a reverse-engineering analyst.',
    `Case: ${caseRecord.title} (id ${caseRecord.id}, kind: ${caseRecord.kind})`,
    '',
    'Local first-pass evidence (produced offline by the Artex workspace):',
    `- sample length: ${analysis.lengthBytes} bytes`,
    `- decoded entropy: ${analysis.entropy ?? 'n/a'} bits/byte`,
    analysis.magic ? `- file signature: ${analysis.magic}` : '- no known file signature matched',
    analysis.byteHistogram ? `- most frequent bytes: ${analysis.byteHistogram.join(', ')}` : '',
    analysis.strings.length ? `- printable strings (first 40): ${JSON.stringify(analysis.strings)}` : '- no printable strings found',
    analysis.notes.length ? `- observations: ${analysis.notes.join(' ')}` : '',
    '',
    'Task:',
    '1. Identify what this sample most likely is (format, encoding, structure, origin).',
    '2. List concrete next steps to confirm it; keep everything lawful.',
    '3. Flag every assumption as CONFIRMED, LIKELY or UNVERIFIED. Do not guess silently.',
    '4. If the sample is truncated or ambiguous, say exactly what extra data you need.',
    '',
    'Sample (may be truncated):',
    '---8<---',
    sampleExcerpt,
    '---8<---',
  ];
  return lines.filter((l) => l !== '').join('\n');
}
