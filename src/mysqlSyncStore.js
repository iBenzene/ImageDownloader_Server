// src/mysqlSyncStore.js

const { readFileSync } = require('node:fs');
const { createPool } = require('mysql2/promise');
const {
    formatSyncCursor,
    mergeRecordChanges,
    readSyncCursor,
    SYNC_COLLECTIONS
} = require('./syncRecords');

const BATCH_SIZE = 100;

const createMysqlSyncStore = (url, caFile) => {
    if (!url || !url.startsWith('mysql://')) {
        throw new Error('DB_TYPE=mysql requires a mysql:// DB_URL');
    }
    const pool = createPool({
        jsonStrings: true,
        ssl: caFile
            ? { ca: readFileSync(caFile), verifyIdentity: true }
            : undefined,
        uri: url
    });

    const init = async () => {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS image_downloader_sync_streams (
                collection VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                last_change_ms BIGINT UNSIGNED NOT NULL DEFAULT 0
            ) ENGINE=InnoDB
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS image_downloader_sync_records (
                collection VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                id VARBINARY(255) NOT NULL,
                changed_ms BIGINT UNSIGNED NOT NULL,
                record_json JSON NOT NULL,
                PRIMARY KEY (collection, id),
                INDEX by_change (collection, changed_ms)
            ) ENGINE=InnoDB
        `);
        const streams = Object.keys(SYNC_COLLECTIONS).map(collection => [
            collection
        ]);
        await pool.query(
            'INSERT IGNORE INTO image_downloader_sync_streams (collection) VALUES ?',
            [streams]
        );
    };

    const write = async (conn, collection, incoming, changeTime) => {
        const ids = [
            ...new Set(
                incoming.map(record => {
                    if (
                        typeof record?.id !== 'string' ||
                        !record.id ||
                        Buffer.byteLength(record.id) > 255
                    ) {
                        throw new Error(
                            '同步记录的 ID 必须为 1 到 255 字节的字符串'
                        );
                    }
                    return record.id;
                })
            )
        ];
        const existing = [];
        for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
            const batch = ids.slice(offset, offset + BATCH_SIZE);
            const placeholders = batch.map(() => '?').join(', ');
            const [rows] = await conn.execute(
                `SELECT record_json FROM image_downloader_sync_records
                 WHERE collection = ? AND id IN (${placeholders})`,
                [collection, ...batch]
            );
            existing.push(...rows.map(row => JSON.parse(row.record_json)));
        }

        const { changes } = mergeRecordChanges(collection, existing, incoming);
        for (let offset = 0; offset < changes.length; offset += BATCH_SIZE) {
            const values = changes
                .slice(offset, offset + BATCH_SIZE)
                .map(record => [
                    collection,
                    record.id,
                    changeTime,
                    JSON.stringify(record)
                ]);
            const placeholders = values.map(() => '(?, ?, ?, ?)').join(', ');
            await conn.execute(
                `REPLACE INTO image_downloader_sync_records
                 (collection, id, changed_ms, record_json) VALUES ${placeholders}`,
                values.flat()
            );
        }
        if (changes.length > 0) {
            await conn.execute(
                'UPDATE image_downloader_sync_streams SET last_change_ms = ? WHERE collection = ?',
                [changeTime, collection]
            );
        }
        return changes.length;
    };

    const sync = async (collection, incoming, { cursor, since }) => {
        if (!Array.isArray(incoming)) {
            throw new Error('同步请求的 records 必须是数组');
        }
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            // 读写都先锁定对应集合, 避免游标越过尚未提交的记录
            const [streams] = await conn.execute(
                `SELECT last_change_ms FROM image_downloader_sync_streams
                 WHERE collection = ? ${incoming.length ? 'FOR UPDATE' : 'LOCK IN SHARE MODE'}`,
                [collection]
            );
            const [[clock]] = await conn.query(
                'SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS UNSIGNED) AS now_ms'
            );
            const lastChange = Number(streams[0].last_change_ms);
            const now = Number(clock.now_ms);
            const changeTime = Math.max(now, lastChange) + 1;
            const count = incoming.length
                ? await write(conn, collection, incoming, changeTime)
                : 0;
            const revision = count ? changeTime : lastChange;
            const fromRevision = readSyncCursor(
                cursor,
                'mysql',
                collection,
                lastChange
            );
            const sinceTime =
                cursor === undefined && since
                    ? new Date(since).getTime()
                    : null;
            const threshold = fromRevision ?? sinceTime;
            let records = [];
            if (threshold === null || Number.isFinite(threshold)) {
                const [rows] = await conn.execute(
                    `SELECT record_json FROM image_downloader_sync_records
                     WHERE collection = ?${threshold !== null ? ' AND changed_ms > ?' : ''}`,
                    threshold !== null ? [collection, threshold] : [collection]
                );
                records = rows.map(row => JSON.parse(row.record_json));
            }
            await conn.commit();
            return {
                cursor: formatSyncCursor('mysql', collection, revision),
                records,
                syncedAt: new Date(Math.max(now, revision)).toISOString()
            };
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    };

    return {
        close: () => pool.end(),
        init,
        sync
    };
};

module.exports = { createMysqlSyncStore };
