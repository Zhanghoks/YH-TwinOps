import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { buildApp } from './apps/api/src/main';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const WEB_ROOT = resolve(ROOT, 'apps/web');
const DIST_DIR = resolve(WEB_ROOT, 'dist');
const PORT = Number(process.env.PORT ?? 3000);
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

function serveStaticFile(urlPath: string, res: import('node:http').ServerResponse): boolean {
  const cleanPath = normalize(decodeURIComponent(urlPath.split('?')[0] ?? '/')).replace(/^(\.\.[/\\])+/, '');
  const candidate = join(DIST_DIR, cleanPath === '/' ? 'index.html' : cleanPath);
  if (!candidate.startsWith(DIST_DIR)) return false;

  const filePath = existsSync(candidate) && statSync(candidate).isFile()
    ? candidate
    : join(DIST_DIR, 'index.html');
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;

  const mime = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'content-type': mime });
  createReadStream(filePath).pipe(res);
  return true;
}

async function start(): Promise<void> {
  const { app: apiApp } = await buildApp({
    dataDir: join(ROOT, 'apps/api/data'),
    listen: false,
  });

  const vite = IS_PROD
    ? null
    : await createViteServer({
        configFile: resolve(WEB_ROOT, 'vite.config.ts'),
        root: WEB_ROOT,
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR !== 'true',
          watch: process.env.DISABLE_HMR === 'true' ? null : {},
        },
      });

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) {
      apiApp.routing(req, res);
      return;
    }

    if (vite !== null) {
      vite.middlewares(req, res, () => {
        res.statusCode = 404;
        res.end('Not found');
      });
      return;
    }

    if (!serveStaticFile(url, res)) {
      res.statusCode = 404;
      res.end('Not found');
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`YH-TwinOps server running at http://${HOST}:${PORT} (${IS_PROD ? 'production' : 'dev'})`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    if (vite !== null) await vite.close();
    await apiApp.close();
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void start();
