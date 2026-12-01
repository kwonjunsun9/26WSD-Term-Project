import express from 'express';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

export function createApp({ db }) {
  const app = express();
  app.disable('x-powered-by');

  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1 FROM meetings LIMIT 1').get();
    } catch {
      return res.status(503).json({
        code: 'DB_UNAVAILABLE',
        message: '데이터베이스에 연결할 수 없습니다.',
      });
    }
    return res.json({ status: 'ok' });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ code: 'NOT_FOUND', message: '요청한 API가 없습니다.' });
  });
  app.use(express.static(publicDir));

  return app;
}
