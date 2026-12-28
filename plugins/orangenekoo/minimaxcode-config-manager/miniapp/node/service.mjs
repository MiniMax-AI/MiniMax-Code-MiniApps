// Request handler for one Mini App runtime. Only redacted results leave this module.
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FILES, MAX, Invalid, need, scan, items, select, pack, unpack, envelope, parse, readfile } from './core.mjs';
import { WritePreference, Vault, createPlatformProtector, atomic, preview as buildPreview, target, merge, commit } from './storage.mjs';

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
export const LANGUAGES = new Set(['auto', 'zh-Hans', 'zh-Hant', 'en']);

function pad2(n) { return String(n).padStart(2, '0'); }

export function backupName(now = new Date()) {
  return 'MCode-' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + '-' +
    pad2(now.getHours()) + pad2(now.getMinutes()) + pad2(now.getSeconds()) + '.mcodebackup';
}

export function decodeBase64(text, maxBytes) {
  need(typeof text === 'string' && text.length > 0 && text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text), 'err.invalidPayload');
  const buf = Buffer.from(text, 'base64');
  need(buf.length > 0 && buf.length <= maxBytes, 'err.tooLarge');
  need(buf.toString('base64') === text, 'err.invalidPayload');
  return buf;
}

function readIds(ids) {
  need(Array.isArray(ids) && ids.length > 0 && ids.every(i => typeof i === 'string' && /^[a-f0-9]{24}$/.test(i)), 'err.selectValid');
  return ids;
}

function applyWarnings(changes) {
  const names = Object.keys(changes);
  const warnings = [
    { key: 'apply.files', args: [names.join(', ')] },
    { key: 'apply.unselected' },
  ];
  if (has(changes, FILES[0])) warnings.push({ key: 'apply.yamlNote' });
  if (has(changes, FILES[1])) warnings.push({ key: 'apply.mcpNote' });
  if (has(changes, FILES[2])) warnings.push({ key: 'apply.rulesNote' });
  return warnings;
}

export class Service {
  constructor(root, folder, protector = null) {
    this.root = root;
    this.folder = folder;
    this.vault = new Vault(folder, protector ?? createPlatformProtector());
    this.preferences = new WritePreference(folder);
    this.languageFile = join(folder, 'config-manager-language.json');
    this.sessions = new Map();
  }

  async writesEnabled() {
    return this.preferences.enabled();
  }

  async getLanguage() {
    try {
      const value = parse(await readfile(this.languageFile, 1024), 'json');
      const keys = Object.keys(value);
      return keys.length === 1 && LANGUAGES.has(value.language) ? value.language : 'auto';
    } catch {
      return 'auto';
    }
  }

  async setLanguage(language) {
    need(LANGUAGES.has(language), 'err.invalidSetting');
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await atomic(this.languageFile, Buffer.from(JSON.stringify({ language }), 'utf8'));
  }

  keep(session, state) {
    const token = randomBytes(16).toString('hex');
    if (!this.sessions.has(session) && this.sessions.size >= 12) throw new Invalid('err.tooManyPreviews');
    this.sessions.set(session, { token, tick: Date.now(), state });
    return token;
  }

  expire() {
    const cutoff = Date.now() - 600000;
    for (const [k, v] of this.sessions) if (v.tick < cutoff) this.sessions.delete(k);
  }

  takePreview(session, revision) {
    const entry = this.sessions.get(session);
    if (!entry || entry.token !== revision || Date.now() - entry.tick >= 600000) {
      throw new Invalid('err.previewExpired');
    }
    return entry;
  }

  putBack(session, entry) {
    entry.tick = Date.now();
    this.sessions.set(session, entry);
  }

  checkRevision(s, expected) {
    need(s.revision === expected, 'err.configChanged');
  }

  async run(req) {
    const session = req.session;
    const action = req.action;
    this.expire();
    if (action === 'cancel') {
      this.sessions.delete(session);
      return { message: { key: 'msg.cancelled' } };
    }
    if (action === 'write-preference') {
      const enabled = req.enabled;
      need(typeof enabled === 'boolean', 'err.invalidSetting');
      if (enabled) need(req.confirmed === true, 'err.confirmRequired');
      await this.preferences.set(enabled);
      const now = await this.writesEnabled();
      return { writes_enabled: now, message: { key: now ? 'msg.writesOn' : 'msg.writesOff' } };
    }
    if (action === 'rollback') {
      need(await this.writesEnabled(), 'err.writesDisabledRollback');
      need(await this.vault.pending(), 'err.noPendingRollback');
      try {
        await this.vault.restore(this.root, { enabled: true });
      } catch (e) {
        if (e instanceof Invalid) throw e;
        throw new Invalid('err.rollbackIncomplete');
      }
      this.sessions.clear();
      return { message: { key: 'msg.rolledBack' }, pending_rollback: false };
    }
    if (action === 'scan' || action === 'preview') {
      const s = await scan(this.root);
      const enabled = await this.writesEnabled();
      const pending = await this.vault.pending();
      const notices = s.notices.filter(n => action === 'scan' || n.key !== 'notice.missing');
      if (pending) notices.push({ key: enabled ? 'notice.pendingRollback' : 'notice.pendingRollbackOff' });
      if (action === 'scan') {
        const token = this.keep(session, { revision: s.revision, data: null });
        return {
          revision: token,
          items: items(s),
          notices,
          writes_enabled: enabled,
          pending_rollback: pending,
        };
      }
      if (pending && enabled && req.pendingChoice !== 'preview') throw new Invalid('err.pendingRollback');
      const raw = decodeBase64(req.data, MAX * 5);
      let locked;
      try { locked = envelope(raw).mode !== 'plain'; }
      catch { throw new Invalid('err.unsupportedBackup'); }
      let data;
      if (locked) {
        if (typeof req.key !== 'string' || !req.key.trim()) throw new Invalid('err.keyRequired');
        data = unpack(raw, req.key.trim());
      } else data = unpack(raw, null);
      const check = await scan(this.root);
      this.checkRevision(s, check.revision);
      const listing = buildPreview(s, data);
      if (pending) for (const item of listing) item.status = 'unavailable';
      const newFiles = new Set(listing.filter(i => i.status === 'new').map(i => target(i.group)));
      for (const name of newFiles) {
        if (!has(s.raw, name)) notices.push({ key: 'notice.willCreate', args: [name] });
      }
      notices.push({ key: 'notice.trustBackup' });
      const token = this.keep(session, { revision: s.revision, data });
      return {
        revision: token,
        items: listing,
        notices,
        writes_enabled: enabled,
        pending_rollback: pending,
      };
    }
    if (action === 'export') {
      const entry = this.takePreview(session, req.revision);
      if (entry.state.data !== null) throw new Invalid('err.invalidAction');
      const s = await scan(this.root);
      this.checkRevision(s, entry.state.revision);
      const ids = readIds(req.ids);
      need(typeof req.encrypted === 'boolean', 'err.selectValid');
      const encrypted = req.encrypted;
      need(encrypted || !items(s).some(m => m.sensitive && ids.includes(m.id)), 'err.encryptRequired');
      const data = select(s, ids);
      const [blob, key] = pack(data, encrypted);
      const again = await scan(this.root);
      this.checkRevision(s, again.revision);
      this.putBack(session, entry);
      return { filename: backupName(), data: blob.toString('base64'), key };
    }
    if (action === 'apply-preview' || action === 'apply') {
      const entry = this.takePreview(session, req.revision);
      if (entry.state.data === null) throw new Invalid('err.invalidAction');
      const s = await scan(this.root);
      this.checkRevision(s, entry.state.revision);
      const ids = readIds(req.ids);
      const enabled = await this.writesEnabled();
      if (action === 'apply-preview') {
        if (!enabled) throw new Invalid('err.writesDisabled');
        await this.validateApply(s, entry.state.data, ids);
        const changes = merge(s, entry.state.data, ids);
        this.putBack(session, entry);
        return { files: Object.keys(changes), warnings: applyWarnings(changes) };
      }
      let committing = false;
      try {
        need(req.confirmed === true, 'err.confirmRequired');
        need(enabled, 'err.writesDisabled');
        await this.validateApply(s, entry.state.data, ids);
        const changes = merge(s, entry.state.data, ids);
        need(await this.writesEnabled(), 'err.writesDisabled');
        committing = true;
        await commit(this.root, s, changes, this.vault, { writesEnabled: true });
      } catch (e) {
        if (committing) this.sessions.delete(session);
        else this.putBack(session, entry);
        throw e;
      }
      this.sessions.clear();
      return { message: { key: 'msg.applied' } };
    }
    throw new Invalid('err.unsupportedAction');
  }

  async validateApply(s, data, ids) {
    const choices = buildPreview(s, data);
    const mapping = new Map(choices.map(i => [i.id, i]));
    for (const id of ids) {
      const item = mapping.get(id);
      need(item && (item.status === 'new' || item.status === 'conflict'), 'err.notApplicable');
      const parent = item.requires;
      need(!parent || ids.includes(parent) || mapping.get(parent)?.status === 'unchanged', 'err.missingDependency');
    }
  }
}
