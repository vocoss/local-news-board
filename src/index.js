import { createDatabase } from './db.js';
import { createServer } from './server.js';

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || 'localpulse.db';

const db = createDatabase(DB_PATH);
const server = createServer({ db });

server.listen(PORT, () => {
  console.log(`동네뉴스 (LocalPulse) 서버가 http://localhost:${PORT} 에서 실행 중입니다.`);
});
