// src/syncRecords.js

const SYNC_COLLECTIONS = {
    history: { key: 'cache/image-downloader/history.json', label: '历史记录' },
    'saved-links': {
        key: 'cache/image-downloader/saved-links.json',
        label: '已收藏链接'
    }
};

const getRecordTime = record => new Date(record.updated_at).getTime();

const formatSyncCursor = (backend, collection, revision) =>
    `v1:${backend}:${collection}:${revision}`;

const readSyncCursor = (cursor, backend, collection, highWatermark) => {
    const prefix = formatSyncCursor(backend, collection, '');
    if (typeof cursor !== 'string' || !cursor.startsWith(prefix)) {
        return null;
    }
    const value = cursor.slice(prefix.length);
    const revision = Number(value);
    return String(revision) === value &&
        Number.isSafeInteger(revision) &&
        revision >= 0 &&
        revision <= highWatermark
        ? revision
        : null;
};

const mergeRecordChanges = (collection, existingRecords, clientRecords) => {
    const records = new Map(existingRecords.map(record => [record.id, record]));
    const changes = new Map();
    for (const incoming of clientRecords) {
        const existing = records.get(incoming.id);
        if (existing && !(getRecordTime(incoming) > getRecordTime(existing))) {
            continue;
        }
        const record =
            collection === 'saved-links' &&
            !incoming.content_key &&
            existing?.content_key &&
            incoming.url === existing.url
                ? { ...incoming, content_key: existing.content_key }
                : incoming;
        records.set(record.id, record);
        changes.set(record.id, record);
    }
    return { changes: [...changes.values()], records: [...records.values()] };
};

module.exports = {
    formatSyncCursor,
    getRecordTime,
    mergeRecordChanges,
    readSyncCursor,
    SYNC_COLLECTIONS
};
