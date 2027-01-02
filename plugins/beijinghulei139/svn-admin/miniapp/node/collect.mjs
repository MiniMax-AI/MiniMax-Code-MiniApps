import { runRemote } from './ssh.mjs';

export const SVN_ROOT = '/data/svncode';

const OVERVIEW_SCRIPT = `ROOT=/data/svncode
for d in "$ROOT"/*; do
  [ -d "$d/db" ] || continue
  n=$(basename "$d")
  rev=$(svnlook youngest "$d" 2>/dev/null)
  dt=$(svnlook date -r "$rev" "$d" 2>/dev/null)
  au=$(svnlook author -r "$rev" "$d" 2>/dev/null)
  sz=$(du -sb "$d" 2>/dev/null | awk '{print $1}')
  dbsz=$(du -sb "$d/db" 2>/dev/null | awk '{print $1}')
  printf 'REPO\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$n" "$rev" "$dt" "$sz" "$dbsz" "$au"
done
df -Pk /data 2>/dev/null | awk 'NR==2{printf "DISK\\t%s\\t%s\\t%s\\t%s\\n",$2,$3,$4,$6}'
ps -ef 2>/dev/null | grep "[s]vnserve" | head -1 | sed 's/^/PROC\\t/'
(ss -lnt 2>/dev/null || netstat -lnt 2>/dev/null) | grep -E ":3690[[:space:]]" | head -1 | sed 's/^/LISTEN\\t/'`;

function parseSvnDate(text) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4})/.exec((text || '').trim());
  if (!m) return null;
  const offset = m[3];
  return `${m[1]}T${m[2]}${offset.slice(0, 3)}:${offset.slice(3)}`;
}

function parseProcessLine(text) {
  const line = text.trim();
  if (!line) return null;
  // ps -ef columns: USER PID PPID C STIME TTY TIME CMD...
  const parts = line.split(/\s+/);
  if (parts.length >= 8 && /^\d+$/.test(parts[1])) {
    return { pid: Number(parts[1]), startText: parts[4], command: parts.slice(7).join(' ') };
  }
  return { pid: null, startText: null, command: line };
}

export async function collectOverview(connection, password) {
  const result = await runRemote(connection, password, OVERVIEW_SCRIPT, { timeoutMs: 30000 });
  if (result.code !== 0 && !result.stdout.trim()) {
    throw Object.assign(new Error('远程采集失败'), { code: 'COLLECT_FAILED' });
  }
  const repos = [];
  let disk = null;
  let proc = null;
  let listening = false;

  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const firstTab = line.indexOf('\t');
    const tag = firstTab === -1 ? line : line.slice(0, firstTab);
    const rest = firstTab === -1 ? '' : line.slice(firstTab + 1);
    if (tag === 'REPO') {
      const [name, rev, dt, sz, dbsz, ...authorParts] = rest.split('\t');
      if (!name) continue;
      const revision = rev ? Number(rev) : null;
      const sizeBytes = sz ? Number(sz) : null;
      const dbSizeBytes = dbsz ? Number(dbsz) : null;
      repos.push({
        name,
        url: `svn://${connection.host}/${name}`,
        revision,
        lastChangedAt: parseSvnDate(dt),
        lastChangedRaw: (dt || '').trim() || null,
        lastChangedBy: authorParts.join('\t').trim() || null,
        sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null,
        dbSizeBytes: Number.isFinite(dbSizeBytes) ? dbSizeBytes : null,
      });
    } else if (tag === 'DISK') {
      const [totalKb, usedKb, availKb, mount] = rest.split('\t');
      const totalBytes = Number(totalKb) * 1024;
      const usedBytes = Number(usedKb) * 1024;
      const availBytes = Number(availKb) * 1024;
      disk = {
        mount: mount || '/data',
        totalBytes,
        usedBytes,
        availBytes,
        usedPercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : null,
      };
    } else if (tag === 'PROC') {
      proc = parseProcessLine(rest);
    } else if (tag === 'LISTEN') {
      listening = true;
    }
  }

  repos.sort((a, b) => (b.lastChangedAt || '').localeCompare(a.lastChangedAt || '') || a.name.localeCompare(b.name));

  return {
    generatedAt: new Date().toISOString(),
    svnRoot: SVN_ROOT,
    connection: {
      host: connection.host,
      port: connection.port,
      username: connection.username,
      hostKeyFingerprint: connection.hostKeyFingerprint,
    },
    repos,
    disk,
    service: {
      running: Boolean(proc),
      listening,
      pid: proc?.pid ?? null,
      startText: proc?.startText ?? null,
      command: proc?.command ?? null,
    },
    totals: {
      repos: repos.length,
      revisions: repos.reduce((sum, r) => sum + (r.revision || 0), 0),
      sizeBytes: repos.reduce((sum, r) => sum + (r.sizeBytes || 0), 0),
    },
  };
}

function shanghaiDate(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function decodeXmlEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// Older Windows clients sometimes stored GBK bytes as if they were Latin-1,
// which svn then serves as UTF-8. Recover readable Chinese when it decodes cleanly.
function recoverLegacyEncoding(text) {
  if (!text) return text;
  if (/[\u3400-\u9fff]/.test(text)) return text;
  if (/[^\x00-\xff]/.test(text)) return text;
  if (!/[\x80-\xff]/.test(text)) return text;
  try {
    const bytes = Buffer.from(text, 'latin1');
    const decoded = new TextDecoder('gbk', { fatal: true }).decode(bytes);
    return /[\u3400-\u9fff]/.test(decoded) ? decoded : text;
  } catch {
    return text;
  }
}

function parseLogXml(xml) {
  const entries = [];
  const re = /<logentry\b[^>]*\brevision="(\d+)"[^>]*>([\s\S]*?)<\/logentry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const revision = Number(m[1]);
    const body = m[2];
    const author = /<author>([\s\S]*?)<\/author>/.exec(body);
    const date = /<date>([\s\S]*?)<\/date>/.exec(body);
    const msg = /<msg>([\s\S]*?)<\/msg>/.exec(body);
    const dateText = date ? decodeXmlEntities(date[1]).trim() : '';
    const parsedDate = dateText ? new Date(dateText) : null;
    entries.push({
      revision,
      author: author ? decodeXmlEntities(author[1]).trim() || '（未知）' : '（未知）',
      date: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null,
      message: msg ? recoverLegacyEncoding(decodeXmlEntities(msg[1]).trim()) : '',
    });
  }
  return entries;
}

export async function collectActivity(connection, password, { days = 90, repo = null, repoNames = [] } = {}) {
  const names = repo ? [repo] : repoNames;
  if (!names.length) throw Object.assign(new Error('没有可用仓库'), { code: 'NO_REPOS' });
  for (const name of names) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw Object.assign(new Error('仓库名不合法'), { code: 'BAD_REPO' });
  }
  const fromDate = days > 0 ? shanghaiDate(new Date(Date.now() - (days - 1) * 86400000)) : null;
  const commands = names.map((name) => {
    const range = fromDate ? `-r "{${fromDate}}:HEAD"` : '';
    return `printf '@@REPO:%s\\n' '${name}'\nsvn log --xml ${range} 'file://${SVN_ROOT}/${name}' 2>/dev/null\nprintf '@@RC:%s\\n' "$?"`;
  });
  const script = commands.join('\n');
  const result = await runRemote(connection, password, script, { timeoutMs: 45000 });

  const commits = [];
  const repoStatus = [];
  const sections = result.stdout.split(/^@@REPO:(.+)$/m);
  for (let i = 1; i < sections.length; i += 2) {
    const repoName = sections[i].trim();
    const chunk = sections[i + 1] || '';
    const rcMatch = /@@RC:(\d+)\s*$/.exec(chunk);
    const rc = rcMatch ? Number(rcMatch[1]) : 0;
    const xml = chunk.replace(/@@RC:\d+\s*$/, '');
    repoStatus.push({ repo: repoName, ok: rc === 0, code: rc });
    if (rc !== 0) continue;
    for (const entry of parseLogXml(xml)) {
      if (fromDate && entry.date && shanghaiDate(new Date(entry.date)) < fromDate) continue;
      commits.push({ repo: repoName, ...entry });
    }
  }

  commits.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.revision - a.revision);

  const authorMap = new Map();
  const repoMap = new Map();
  const dayMap = new Map();
  for (const c of commits) {
    authorMap.set(c.author, (authorMap.get(c.author) || 0) + 1);
    repoMap.set(c.repo, (repoMap.get(c.repo) || 0) + 1);
    const dayKey = c.date ? shanghaiDate(new Date(c.date)) : null;
    if (dayKey) dayMap.set(dayKey, (dayMap.get(dayKey) || 0) + 1);
  }

  const byAuthor = [...authorMap.entries()]
    .map(([author, count]) => ({ author, count }))
    .sort((a, b) => b.count - a.count || a.author.localeCompare(b.author));
  const byRepo = names.map((name) => ({ repo: name, count: repoMap.get(name) || 0 }));
  const daily = [...dayMap.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const recent = commits.slice(0, 40).map((c) => ({
    repo: c.repo,
    revision: c.revision,
    author: c.author,
    date: c.date,
    message: c.message,
  }));

  return {
    generatedAt: new Date().toISOString(),
    range: {
      days,
      fromDate,
      to: new Date().toISOString(),
    },
    timezone: 'Asia/Shanghai',
    totalCommits: commits.length,
    authorCount: byAuthor.length,
    activeRepos: byRepo.filter((r) => r.count > 0).length,
    byAuthor,
    byRepo,
    daily,
    recent,
    repoStatus,
  };
}

