import { createApp } from './app.js';
import { openDb } from './db.js';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || '3000');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT는 1~65535 사이의 정수여야 합니다.');
}

const db = openDb();
const app = createApp({ db });
const server = app.listen(port, host, (error) => {
  if (error) {
    db.close();
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  console.log(`DO Eat! 접속 주소: http://${host}:${port}/`);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => db.close()));
  }
});
