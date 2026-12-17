import express from 'express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { ApiError, sendApiError } from './http.js';
import { createTeamsRouter } from './teams.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const siteHeader = readFileSync(new URL('./views/header.html', import.meta.url), 'utf8').trimEnd();
const siteFooter = readFileSync(new URL('./views/footer.html', import.meta.url), 'utf8').trimEnd();
const siteDialogs = readFileSync(new URL('./views/dialogs.html', import.meta.url), 'utf8').trimEnd();

function readPage(file, header = siteHeader) {
  return readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace('<!-- site-header -->', () => header)
    .replace('<!-- site-footer -->', () => siteFooter)
    .replace('<!-- site-dialogs -->', () => siteDialogs);
}

export function createApp({ db, secureCookie = process.env.SESSION_COOKIE_SECURE === 'true' }) {
  const app = express();
  app.disable('x-powered-by');
  const homePage = readPage('../public/index.html');
  const workspacePage = readPage('../public/workspace.html');
  const foodPickerHeader = siteHeader.replace('href="/food-picker"', '$& aria-current="page"');
  const foodPickerPage = readPage('./views/food-picker.html', foodPickerHeader);
  const mealPage = readPage('./views/food-picker.html');

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const fetchSite = req.get('Sec-Fetch-Site');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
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

  app.get(['/', '/index.html'], (_req, res) => res.send(homePage));
  app.get('/food-picker', (_req, res) => res.send(foodPickerPage));
  app.get(['/workspace.html', '/login', '/register', '/teams', '/teams/:teamId', '/teams/:teamId/board', '/teams/:teamId/meetings/:meetingId'], (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.send(workspacePage);
  });
  app.get('/teams/:teamId/meetings/:meetingId/meal', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.send(mealPage);
  });
  app.use(express.static(publicDir));

  return app;
}
