// app.js

// 加载环境变量
if (process.env.NODE_ENV !== 'production') {
    try {
        require('dotenv').config({ path: '.env.local' });
    } catch (error) {
        console.warn(`Failed to load .env.local: ${error.message}`);
    }
}

const express = require('express');
const app = express();
const port = process.env.PORT || 3080;

// 使用 body-parser 来解析 POST 请求体, 支持较大的同步数据
const bodyParser = require('body-parser');
app.use(bodyParser.json({ limit: '20mb' }));

// 引入路由模块
const healthzRouter = require('./routes/healthz');
const extractRouter = require('./routes/api/extract');
const historyRouter = require('./routes/api/history');
const savedLinksRouter = require('./routes/api/savedLinks');

// 使用路由模块
app.use('/healthz', healthzRouter);
app.use('/api/v1/extract', extractRouter);
app.use('/api/v1/resolve', require('./routes/api/resolve'));
app.use('/api/v1/history', historyRouter);
app.use('/api/v1/saved-links', savedLinksRouter);

// 从环境变量中读取 Token
const token = process.env.TOKEN || 'default_token';
app.set('token', token);

// 从环境变量中读取 Cookies
const xhsCookie = process.env.XHS_COOKIE || '';
const bilibiliCookie = process.env.BILIBILI_COOKIE || '';
const pixivCookie = process.env.PIXIV_COOKIE || '';
const twitterCookie = process.env.TWITTER_COOKIE || '';
app.set('xhsCookie', xhsCookie);
app.set('bilibiliCookie', bilibiliCookie);
app.set('pixivCookie', pixivCookie);
app.set('twitterCookie', twitterCookie);

// 从环境变量中读取 S3 配置
const s3Endpoint = process.env.S3_ENDPOINT || '';
const s3Bucket = process.env.S3_BUCKET || '';
const s3AccessKeyId = process.env.S3_ACCESS_KEY_ID || '';
const s3SecretAccessKey = process.env.S3_SECRET_ACCESS_KEY || '';
const s3PublicBase = process.env.S3_PUBLIC_BASE || ''; // 可选: CDN 或自定义域名

app.set('s3Endpoint', s3Endpoint);
app.set('s3Bucket', s3Bucket);
app.set('s3AccessKeyId', s3AccessKeyId);
app.set('s3SecretAccessKey', s3SecretAccessKey);
app.set('s3PublicBase', s3PublicBase);

const { createJsonSyncStore } = require('./src/jsonSyncStore');
const { createMysqlSyncStore } = require('./src/mysqlSyncStore');

// 从环境变量中读取其他配置
const enableCacheReuse = process.env.ENABLE_CACHE_REUSE === 'true';
const extractCacheTtl = process.env.EXTRACT_CACHE_TTL_SECONDS || '';
app.set('enableCacheReuse', enableCacheReuse);
app.set('extractCacheTtl', extractCacheTtl);

// 注册 App 实例
const { setApp } = require('./utils/common');
setApp(app);

// 注册错误处理中间件
app.use((err, req, res, next) => {
    // Express uses the four-argument signature to identify error middleware.
    void req;
    console.error('[' + new Date().toLocaleString() + '] 捕获到错误:', err);
    if (res.headersSent) {
        return next(err);
    }

    try {
        res.status(500).json({
            error: `服务器内部错误: ${err.message}`,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error(
            `[${new Date().toLocaleString()}] 响应客户端失败: ${error.message}`
        );
    }
});

const start = async () => {
    const backend = process.env.DB_TYPE || 'json';
    if (backend !== 'json' && backend !== 'mysql') {
        throw new Error('DB_TYPE must be json or mysql');
    }

    if (backend === 'mysql') {
        const store = createMysqlSyncStore(
            process.env.DB_URL,
            process.env.DB_SSL_CA_FILE
        );
        try {
            await store.init();
        } catch (error) {
            await store.close();
            throw error;
        }
        app.set('syncStore', store);
    } else {
        app.set(
            'syncStore',
            createJsonSyncStore(() => ({
                accessKeyId: s3AccessKeyId,
                bucket: s3Bucket,
                endpoint: s3Endpoint,
                secretAccessKey: s3SecretAccessKey
            }))
        );
    }

    app.listen(port, () => {
        console.log(
            `Server is running at http://0.0.0.0:${port} (sync storage: ${backend})`
        );
    });
};

start().catch(error => {
    console.error(`服务端启动失败: ${error.message}`);
    process.exitCode = 1;
});
