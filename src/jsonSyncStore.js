// src/jsonSyncStore.js

const { createS3Client, getObject, putObject } = require('./s3Client');
const {
    formatSyncCursor,
    getRecordTime,
    mergeRecordChanges,
    readSyncCursor,
    SYNC_COLLECTIONS
} = require('./syncRecords');

const getRevision = record => record._syncRevision ?? 0;
const toApiRecord = ({ _syncRevision: revision, ...record }) => {
    void revision;
    return record;
};

const createJsonSyncStore = getConfig => {
    const getStorage = () => {
        const { bucket, ...config } = getConfig();
        return { bucket, s3: createS3Client(config) };
    };

    return {
        async sync(collection, clientRecords, { cursor, since }) {
            const { bucket, s3 } = getStorage();
            const { key, label } = SYNC_COLLECTIONS[collection];
            for (let attempt = 1; ; attempt++) {
                try {
                    const result = await getObject(s3, bucket, key);
                    const serverRecords = result
                        ? JSON.parse(result.content)
                        : [];
                    if (!Array.isArray(serverRecords)) {
                        throw new Error(`同步文件必须包含记录数组: ${key}`);
                    }

                    const previousRevision = serverRecords.reduce(
                        (highest, record) =>
                            Math.max(highest, getRevision(record)),
                        0
                    );
                    const fromRevision = readSyncCursor(
                        cursor,
                        'json',
                        collection,
                        previousRevision
                    );
                    let revision = previousRevision;
                    let records = serverRecords;
                    if (clientRecords.length > 0) {
                        const merged = mergeRecordChanges(
                            collection,
                            serverRecords,
                            clientRecords
                        );
                        if (merged.changes.length > 0) {
                            // 和记录使用同一次条件写入, 冲突重试后重新分配版本
                            revision = Math.max(
                                Date.now(),
                                previousRevision + 1
                            );
                            const changedIds = new Set(
                                merged.changes.map(record => record.id)
                            );
                            records = merged.records.map(record =>
                                changedIds.has(record.id)
                                    ? { ...record, _syncRevision: revision }
                                    : record
                            );
                            await putObject(
                                s3,
                                bucket,
                                key,
                                JSON.stringify(records, null, 2),
                                'application/json',
                                result?.etag
                                    ? { IfMatch: result.etag }
                                    : { IfNoneMatch: '*' }
                            );
                            console.log(
                                `[${new Date().toLocaleString()}] 同步${label}成功, 共 ${records.length} 条记录`
                            );
                        }
                    }

                    if (fromRevision !== null) {
                        records = records.filter(
                            record => getRevision(record) > fromRevision
                        );
                    } else if (cursor === undefined && since) {
                        const sinceTime = new Date(since).getTime();
                        records = records.filter(
                            record => getRecordTime(record) > sinceTime
                        );
                    }
                    return {
                        cursor: formatSyncCursor('json', collection, revision),
                        records: records.map(toApiRecord),
                        syncedAt: new Date().toISOString()
                    };
                } catch (error) {
                    if (
                        error.name !== 'PreconditionFailed' &&
                        error.$metadata?.httpStatusCode !== 412
                    ) {
                        throw error;
                    }
                    console.warn(
                        `[${new Date().toLocaleString()}] 同步${label}冲突, 第 ${attempt} 次重试...`
                    );
                    if (attempt === 10) {
                        throw new Error('服务器繁忙, 请稍后重试', {
                            cause: error
                        });
                    }
                    const delay = Math.min(
                        1000,
                        Math.pow(2, attempt) * 50 + Math.random() * 200
                    );
                    await new Promise(resolve => setTimeout(resolve, delay));
                }
            }
        }
    };
};

module.exports = { createJsonSyncStore };
