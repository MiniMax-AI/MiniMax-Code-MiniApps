/**
 * Домен-сервис корпоративной почты.
 *
 * Все изменения идут через этот модуль: он валидирует вход, пишет состояние
 * в dataDir атомарно и только после этого отдаёт результат вызывающему коду.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildSeed } from './seed.mjs';

export const FOLDERS = [
  { id: 'inbox', name: 'Входящие' },
  { id: 'sent', name: 'Отправленные' },
  { id: 'drafts', name: 'Черновики' },
  { id: 'archive', name: 'Архив' },
  { id: 'spam', name: 'Спам' },
  { id: 'trash', name: 'Корзина' },
];

const FOLDER_IDS = new Set(FOLDERS.map((folder) => folder.id));
const ADDRESS_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_SUBJECT = 200;
const MAX_BODY = 20000;
const MAX_RECIPIENTS = 20;

export class ValidationError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

function cleanString(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n/g, '\n').trim().slice(0, max);
}

function parseAddressList(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item ?? '').trim())
      .filter((item) => item.length > 0)
      .map((address) => ({ name: '', address: address.toLowerCase() }));
  }
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const match = /^"?([^"<]*)"?\s*<([^>]+)>$/.exec(part);
      if (match) {
        return { name: cleanString(match[1], 80), address: match[2].trim().toLowerCase() };
      }
      return { name: '', address: part.toLowerCase() };
    });
}

function assertAddresses(list, field, { allowEmpty = true } = {}) {
  if (!list.length && !allowEmpty) {
    throw new ValidationError('Укажите хотя бы одного адресата', field);
  }
  if (list.length > MAX_RECIPIENTS) {
    throw new ValidationError('Слишком много адресатов за одно письмо', field);
  }
  for (const item of list) {
    if (!ADDRESS_PATTERN.test(item.address)) {
      throw new ValidationError('Адрес «' + item.address + '» указан некорректно', field);
    }
  }
  return list;
}

function snippetOf(body) {
  return body.replace(/\s+/g, ' ').trim().slice(0, 160);
}

function normalizeAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object')
    .slice(0, 10)
    .map((item) => ({
      name: cleanString(item.name, 160) || 'вложение',
      size: Number.isFinite(item.size) ? Math.max(0, Math.trunc(item.size)) : 0,
      type: cleanString(item.type, 120),
      content: typeof item.content === 'string' ? item.content.slice(0, 400000) : null,
    }));
}

export class Mailbox {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = join(dataDir, 'mailbox.json');
    this.state = null;
    this.saveTimer = null;
    this.pendingSave = null;
  }

  async load() {
    await mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.accounts) || !Array.isArray(parsed.messages)) {
        throw new Error('malformed');
      }
      this.state = parsed;
      if (!parsed.preferences) {
        this.state.preferences = buildSeed().preferences;
      }
    } catch {
      this.state = buildSeed();
      await this.flush();
    }
    return this.state;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, 120);
  }

  async flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.pendingSave) await this.pendingSave;
    const payload = JSON.stringify(this.state, null, 2);
    const temp = this.file + '.tmp';
    const task = (async () => {
      await writeFile(temp, payload, 'utf8');
      await rename(temp, this.file);
    })();
    this.pendingSave = task.catch(() => undefined);
    await this.pendingSave;
  }

  dispose() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  accounts() {
    return this.state.accounts.map((account) => {
      const own = this.state.messages.filter((message) => message.accountId === account.id);
      return {
        id: account.id,
        address: account.address,
        displayName: account.displayName,
        role: account.role,
        unread: own.filter((message) => message.folder === 'inbox' && !message.read).length,
        total: own.filter((message) => message.folder === 'inbox').length,
      };
    });
  }

  folders(accountId) {
    const account = this.accountById(accountId);
    if (!account) return FOLDERS.map((folder) => ({ id: folder.id, name: folder.name, total: 0, unread: 0 }));
    const own = this.state.messages.filter((message) => message.accountId === account.id);
    return FOLDERS.map((folder) => {
      const inFolder = own.filter((message) => message.folder === folder.id);
      return {
        id: folder.id,
        name: folder.name,
        total: inFolder.length,
        unread: inFolder.filter((message) => !message.read && folder.id === 'inbox').length,
      };
    });
  }

  accountByAddress(address) {
    const normalized = String(address ?? '').trim().toLowerCase();
    return this.state.accounts.find((account) => account.address === normalized) ?? null;
  }

  /** Ящик находится и по внутреннему идентификатору, и по почтовому адресу. */
  accountById(id) {
    const value = String(id ?? '').trim();
    if (!value) return null;
    return (
      this.state.accounts.find((account) => account.id === value) ??
      this.accountByAddress(value)
    );
  }

  listMessages({ accountId, folder, query }) {
    const account = this.accountById(accountId);
    if (!account) return [];
    const text = cleanString(query, 120).toLowerCase();
    const own = this.state.messages.filter((message) => message.accountId === account.id);
    const scoped = text
      ? own.filter((message) => message.folder !== 'trash' && message.folder !== 'spam')
      : own.filter((message) => message.folder === folder);
    const matched = text
      ? scoped.filter((message) => {
          const haystack = [
            message.subject,
            message.body,
            message.from.name,
            message.from.address,
            ...message.to.map((item) => item.address),
            ...message.cc.map((item) => item.address),
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(text);
        })
      : scoped;
    return matched
      .slice()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .map((message) => this.toListItem(message));
  }

  toListItem(message) {
    return {
      id: message.id,
      folder: message.folder,
      from: message.from,
      to: message.to,
      subject: message.subject,
      snippet: snippetOf(message.body),
      date: message.date,
      read: message.read,
      starred: message.starred,
      attachmentCount: message.attachments.length,
    };
  }

  getMessage(id, accountId) {
    const message = this.state.messages.find((item) => item.id === id);
    if (!message) return null;
    if (accountId) {
      const account = this.accountById(accountId);
      if (!account || message.accountId !== account.id) return null;
    }
    return message;
  }

  markRead(id, accountId, read) {
    const message = this.getMessage(id, accountId);
    if (!message) throw new ValidationError('Письмо не найдено', 'id');
    message.read = Boolean(read);
    this.scheduleSave();
    return message;
  }

  toggleStar(id, accountId) {
    const message = this.getMessage(id, accountId);
    if (!message) throw new ValidationError('Письмо не найдено', 'id');
    message.starred = !message.starred;
    this.scheduleSave();
    return message;
  }

  move(id, accountId, folder) {
    if (!FOLDER_IDS.has(folder)) throw new ValidationError('Неизвестная папка', 'folder');
    const message = this.getMessage(id, accountId);
    if (!message) throw new ValidationError('Письмо не найдено', 'id');
    message.folder = folder;
    if (folder !== 'inbox') message.read = true;
    this.scheduleSave();
    return message;
  }

  remove(id, accountId) {
    const message = this.getMessage(id, accountId);
    if (!message) throw new ValidationError('Письмо не найдено', 'id');
    if (message.folder === 'trash') {
      this.state.messages = this.state.messages.filter((item) => item.id !== id);
    } else {
      message.folder = 'trash';
      message.read = true;
    }
    this.scheduleSave();
    return message;
  }

  saveDraft(payload) {
    const account = this.accountById(payload.accountId);
    if (!account) throw new ValidationError('Ящик не найден', 'accountId');
    const to = assertAddresses(parseAddressList(payload.to), 'to');
    const cc = assertAddresses(parseAddressList(payload.cc), 'cc');
    const bcc = assertAddresses(parseAddressList(payload.bcc), 'bcc');
    const subject = cleanString(payload.subject, MAX_SUBJECT);
    const body = cleanString(payload.body, MAX_BODY);
    const attachments = normalizeAttachments(payload.attachments);
    const id = payload.id && this.getMessage(payload.id, account.id) ? payload.id : 'm-' + randomUUID();
    const now = new Date().toISOString();
    const existing = payload.id ? this.getMessage(payload.id, account.id) : null;
    if (existing) {
      existing.to = to;
      existing.cc = cc;
      existing.bcc = bcc;
      existing.subject = subject;
      existing.body = body;
      existing.attachments = attachments;
      existing.date = now;
      existing.folder = 'drafts';
      this.scheduleSave();
      return existing;
    }
    const draft = {
      id,
      accountId: account.id,
      folder: 'drafts',
      from: { name: account.displayName, address: account.address },
      to,
      cc,
      bcc,
      subject,
      body,
      date: now,
      read: true,
      starred: false,
      attachments,
      delivery: 'draft',
    };
    this.state.messages.push(draft);
    this.scheduleSave();
    return draft;
  }

  send(payload) {
    const account = this.accountById(payload.accountId);
    if (!account) throw new ValidationError('Ящик не найден', 'accountId');
    const to = assertAddresses(parseAddressList(payload.to), 'to', { allowEmpty: false });
    const cc = assertAddresses(parseAddressList(payload.cc), 'cc');
    const bcc = assertAddresses(parseAddressList(payload.bcc), 'bcc');
    const subject = cleanString(payload.subject, MAX_SUBJECT);
    const body = cleanString(payload.body, MAX_BODY);
    if (!subject && !body) {
      throw new ValidationError('Заполните тему или текст письма', 'body');
    }
    const attachments = normalizeAttachments(payload.attachments);
    const now = new Date().toISOString();
    const id = 'm-' + randomUUID();

    const sent = {
      id,
      accountId: account.id,
      folder: 'sent',
      from: { name: account.displayName, address: account.address },
      to,
      cc,
      bcc,
      subject,
      body,
      date: now,
      read: true,
      starred: false,
      attachments,
      delivery: 'local',
    };
    this.state.messages.push(sent);

    const delivered = [];
    const queued = [];
    for (const recipient of [...to, ...cc, ...bcc]) {
      const local = this.accountByAddress(recipient.address);
      if (local) {
        this.state.messages.push({
          id: 'm-' + randomUUID(),
          accountId: local.id,
          folder: 'inbox',
          from: { name: account.displayName, address: account.address },
          to: [{ name: local.displayName, address: local.address }],
          cc: [],
          bcc: [],
          subject,
          body,
          date: now,
          read: false,
          starred: false,
          attachments,
          delivery: 'local',
        });
        delivered.push(local.address);
      } else if (!queued.includes(recipient.address)) {
        queued.push(recipient.address);
      }
    }

    if (payload.draftId) {
      const draft = this.getMessage(payload.draftId, account.id);
      if (draft && draft.folder === 'drafts') {
        this.state.messages = this.state.messages.filter((item) => item.id !== draft.id);
      }
    }

    this.scheduleSave();
    return { sent, delivered, queued };
  }

  getPreferences() {
    return this.state.preferences;
  }

  setPreferences(patch) {
    const preferences = this.state.preferences;
    if (patch.theme && ['system', 'light', 'dark'].includes(patch.theme)) {
      preferences.theme = patch.theme;
    }
    if (patch.density && ['comfortable', 'compact'].includes(patch.density)) {
      preferences.density = patch.density;
    }
    if (patch.signatures && typeof patch.signatures === 'object') {
      for (const [accountId, signature] of Object.entries(patch.signatures)) {
        if (!this.accountById(accountId)) continue;
        preferences.signatures[accountId] = cleanString(signature, 2000);
      }
    }
    this.scheduleSave();
    return preferences;
  }
}
