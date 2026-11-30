import { createNote, UserError } from './model.js';

export function markPending(note, revision = note.sync?.revision || 0) {
  return { ...note, sync: { revision, dirty: true, mutationId: crypto.randomUUID() } };
}

export function publicNote(note) {
  const { id, text, title, url, createdAt, updatedAt, tags, comment, reviewed } = note;
  return { id, text, title, url, createdAt, updatedAt, tags: [...(tags || [])], comment: comment || '', reviewed: Boolean(reviewed),
    ...(note.content ? { content: structuredClone(note.content) } : {}), ...(note.anchor ? { anchor: structuredClone(note.anchor) } : {}) };
}

export function importedNote(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.text !== 'string') {
    throw new UserError('Tệp chứa ghi chú không hợp lệ. Mỗi ghi chú cần có nội dung văn bản.');
  }
  const id = typeof input.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(input.id) ? input.id : crypto.randomUUID();
  const note = createNote(input, { id });
  for (const key of ['createdAt', 'updatedAt']) {
    if (typeof input[key] === 'string' && Number.isFinite(new Date(input[key]).getTime())) note[key] = new Date(input[key]).toISOString();
  }
  note.reviewed = input.reviewed === true;
  return note;
}

function remoteNote(record, existing) {
  const note = importedNote({ ...record.note, id: record.id });
  if (existing?.delivery) note.delivery = existing.delivery;
  note.sync = { revision: record.revision, dirty: false, mutationId: record.mutationId };
  return note;
}

export function mergeSync(current, sentChanges, response) {
  if (!Array.isArray(response?.records) || !Array.isArray(response?.conflicts)) throw new UserError('Máy chủ trả về dữ liệu đồng bộ không hợp lệ.');
  const notes = new Map(current.notes.map(note => [note.id, structuredClone(note)]));
  const tombstones = new Map(current.tombstones.map(item => [item.id, structuredClone(item)]));
  const sent = new Map(sentChanges.map(change => [change.id, change]));
  const conflicts = new Set(response.conflicts);
  const seen = new Set();
  let conflictCount = 0;
  for (const record of response.records) {
    if (!record || typeof record.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(record.id) ||
      !Number.isSafeInteger(record.revision) || record.revision < 1 || typeof record.mutationId !== 'string' ||
      typeof record.deleted !== 'boolean' || (!record.deleted && (!record.note || typeof record.note.text !== 'string')) || seen.has(record.id)) {
      throw new UserError('Máy chủ trả về dữ liệu đồng bộ không hợp lệ.');
    }
    seen.add(record.id);
    const local = notes.get(record.id);
    const deletion = tombstones.get(record.id);
    const localMutation = local?.sync || deletion;
    const sentChange = sent.get(record.id);
    const acknowledged = sentChange && sentChange.mutationId === record.mutationId;
    if (acknowledged && localMutation?.dirty && localMutation.mutationId !== sentChange.mutationId) {
      // The user edited while the HTTP request was in flight. Keep that edit,
      // but advance its base revision so the next request can send it safely.
      if (local) local.sync.revision = record.revision;
      if (deletion) deletion.revision = record.revision;
      continue;
    }
    if (conflicts.has(record.id) && sentChange && localMutation?.dirty) {
      if (local) {
        const copy = markPending(importedNote({ ...publicNote(local), id: crypto.randomUUID(), title: local.title.slice(0, 980) + ' (bản trên máy)' }), 0);
        notes.set(copy.id, copy);
      }
      // A stale delete also keeps the newer remote edit rather than destroying it.
      conflictCount += 1;
    } else if (localMutation?.dirty && !acknowledged) {
      // Another pending batch owns this local edit. Don't replace it during a pull.
      continue;
    }
    tombstones.delete(record.id);
    if (record.deleted) notes.delete(record.id);
    else notes.set(record.id, remoteNote(record, local));
  }
  for (const id of conflicts) if (!seen.has(id)) throw new UserError('Máy chủ chưa trả đủ bản ghi xung đột. Ghi chú trên máy vẫn được giữ.');
  return { notes: [...notes.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), tombstones: [...tombstones.values()], conflictCount };
}
