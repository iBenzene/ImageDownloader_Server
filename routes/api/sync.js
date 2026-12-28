// routes/api/sync.js

const express = require('express');
const { SYNC_COLLECTIONS } = require('../../src/syncRecords');
const { getApp } = require('../../utils/common');

const createSyncRouter = collection => {
    const router = express.Router();
    const { label } = SYNC_COLLECTIONS[collection];

    router.post('/sync', async (req, res) => {
        const { cursor, since, token } = req.query;
        const app = getApp();
        if (token !== app.get('token')) {
            return res.status(401).json({ error: '认证失败' });
        }

        try {
            const result = await app
                .get('syncStore')
                .sync(collection, req.body?.records || [], { cursor, since });
            return res.json(result);
        } catch (error) {
            console.error(
                `[${new Date().toLocaleString()}] 同步${label}失败:`,
                error
            );
            return res.status(500).json({
                error: `同步${label}失败: ${error.message || 'UnknownError'}`
            });
        }
    });

    return router;
};

module.exports = { createSyncRouter };
