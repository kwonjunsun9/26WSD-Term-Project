import express from 'express';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { ApiError, sendApiError } from './http.js';
import { createTeamsRouter } from './teams.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

export function createApp({ db, secureCookie = process.env.SESSION_COOKIE_SECURE === 'true' }) {
  const app = express();
  app.disable('x-powered-by');

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const fetchSite = req.get('Sec-Fetch-Site');
    if (['POST', 'PATCH', 'DELETE'].includes(req.method) &&
        fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      throw new ApiError(403, 'CROSS_ORIGIN_REQUEST', '서비스 화면에서 다시 요청해 주세요.');
    }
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

  const auth = createAuth(db, { secureCookie });
  app.use('/api', auth.router);
  app.use('/api/teams', createTeamsRouter(db, auth.requireUser));
  app.use('/api', (_req, res) => {
    res.status(404).json({ code: 'NOT_FOUND', message: '요청한 API가 없습니다.' });
  });
  app.use('/api', sendApiError);

  app.get(['/login', '/register', '/teams', '/teams/:teamId', '/teams/:teamId/meetings/:meetingId'], (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile('workspace.html', { root: publicDir });
  });
  app.use(express.static(publicDir));

  return app;
}
