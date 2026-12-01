import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAppDataDirs } from './lib/appdata.mjs';
import {
  buildContextSnapshot,
  buildContextSnapshotSync,
  buildConversationsList,
  buildConversationsListSync,
} from './lib/snapshot.mjs';
import { isLsConfigured } from './lib/subagents.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, 'web');
const LOGO_PATH = join(__dirname, '..', '..', 'assets', 'logo.png');

export const STATIC_ROUTES = {
  '/': { file: join(WEB_DIR, 'index.html'), contentType: 'text/html; charset=utf-8' },
  '/index.html': { file: join(WEB_DIR, 'index.html'), contentType: 'text/html; charset=utf-8' },
  '/styles.css': { file: join(WEB_DIR, 'styles.css'), contentType: 'text/css; charset=utf-8' },
  '/bees.js': { file: join(WEB_DIR, 'bees.js'), contentType: 'application/javascript; charset=utf-8' },
  '/app.js': { file: join(WEB_DIR, 'app.js'), contentType: 'application/javascript; charset=utf-8' },
  '/logo.png': { file: LOGO_PATH, contentType: 'image/png', binary: true },
};

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
};

export function buildPreloadScript() {
  return `(() => {
  const LIGHT = {
    '--background': '#f7f7f8',
    '--card': '#ffffff',
    '--secondary': '#e6e7e9',
    '--muted': '#eff0f1',
    '--foreground': '#1d1f21',
    '--secondary-foreground': '#3d4348',
    '--muted-foreground': '#5d676f',
    '--placeholder': '#9da5ab',
    '--border': 'rgba(0, 0, 0, 0.08)',
    '--card-border': 'rgba(0, 0, 0, 0.10)',
    '--primary': '#007acc',
    '--primary-foreground': '#ffffff',
    '--error': '#cb3d3d',
    '--code-foreground': '#1d1f21',
    '--font-family': '"Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--editor-font-family': '"Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
  };
  const DARK = {
    '--background': '#111215',
    '--card': '#191b1f',
    '--secondary': '#25282e',
    '--muted': '#1e2025',
    '--foreground': '#eceef1',
    '--secondary-foreground': '#c2c8d0',
    '--muted-foreground': '#8c95a0',
    '--placeholder': '#5f6771',
    '--border': 'rgba(255, 255, 255, 0.08)',
    '--card-border': 'rgba(255, 255, 255, 0.10)',
    '--primary': '#4da6ff',
    '--primary-foreground': '#ffffff',
    '--error': '#e25c5c',
    '--code-foreground': '#eceef1',
    '--font-family': '"Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--editor-font-family': '"Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
  };
  const params = new URLSearchParams(location.search);
  const forcedTheme = params.get('theme');
  const applyTheme = (mode) => {
    const tokens = mode === 'dark' ? DARK : LIGHT;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v);
  };
  const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  const initialMode = forcedTheme === 'dark' || forcedTheme === 'light'
    ? forcedTheme
    : (mq && mq.matches ? 'dark' : 'light');
  applyTheme(initialMode);
  if (!forcedTheme && mq && mq.addEventListener) {
    mq.addEventListener('change', (e) => applyTheme(e.matches ? 'dark' : 'light'));
  }
  window.sidecar = {
    __standalone: true,
    conversationId: params.get('conversationId') || '',
    fetch: (input, init) => fetch(input, init),
    ui: {
      toggleConversation(convId) {
        console.info('[Context Hive standalone] toggleConversation:', convId);
      },
      toggleAuxPane(req) {
        console.info('[Context Hive standalone] toggleAuxPane:', req);
      },
    },
  };
})();
`;
}

function readStaticAsset(route) {
  const entry = STATIC_ROUTES[route];
  if (!entry || !existsSync(entry.file)) return null;
  return {
    body: entry.binary ? readFileSync(entry.file) : readFileSync(entry.file, 'utf-8'),
    contentType: entry.contentType,
  };
}

export function createRequestHandlers({
  mode = 'standalone',
  allowFixtures = mode === 'standalone',
  getFixture = null,
  defaultConversationId = '',
  appDataDirs = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  return {
    async handleHealth() {
      const dirs = Array.isArray(appDataDirs) ? appDataDirs : findAppDataDirs(env);
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        headers: NO_STORE_HEADERS,
        body: JSON.stringify({
          ok: true,
          plugin: 'context-hive',
          sidecar: 'context_hive',
          mode,
          nodeVersion: process.version,
          appDataDirs: dirs,
          lsConfigured: isLsConfigured(env),
        }),
      };
    },

    async handleConversations(query = {}) {
      const limit = Number(query.limit) || 20;
      const payload = await buildConversationsList({ limit, appDataDirs, env, fetchImpl });
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        headers: NO_STORE_HEADERS,
        body: JSON.stringify(payload),
      };
    },

    async handleContext(query = {}) {
      const conversationId =
        typeof query.conversationId === 'string' && query.conversationId.trim()
          ? query.conversationId.trim()
          : defaultConversationId;
      const etag = typeof query.etag === 'string' ? query.etag : '';
      const force = query.force === '1' || query.force === 'true';
      const fixture = typeof query.fixture === 'string' ? query.fixture.trim() : '';

      const res = await buildContextSnapshot({
        conversationId,
        etag,
        force,
        fixture,
        allowFixtures: allowFixtures || env.CONTEXT_HIVE_ALLOW_FIXTURES === '1',
        getFixture,
        appDataDirs,
        env,
        fetchImpl,
      });

      return {
        status: res.status,
        contentType: 'application/json; charset=utf-8',
        headers: NO_STORE_HEADERS,
        body: JSON.stringify(res.body),
      };
    },

    handleStatic(pathname) {
      if (pathname === '/preload.js' && mode === 'standalone') {
        return {
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          headers: NO_STORE_HEADERS,
          body: buildPreloadScript(),
        };
      }
      const asset = readStaticAsset(pathname);
      if (!asset) {
        return {
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          headers: NO_STORE_HEADERS,
          body: 'Not found',
        };
      }
      return {
        status: 200,
        contentType: asset.contentType,
        headers: NO_STORE_HEADERS,
        body: asset.body,
      };
    },
  };
}

export async function startStandaloneServer({
  port = 4173,
  host = '127.0.0.1',
  getFixture = null,
  appDataDirs = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const handlers = createRequestHandlers({
    mode: 'standalone',
    allowFixtures: true,
    getFixture,
    defaultConversationId: env.ANTIGRAVITY_CONVERSATION_ID || '',
    appDataDirs,
    env,
    fetchImpl,
  });

  const server = createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE_HEADERS });
        res.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
      }

      const url = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
      const pathname = url.pathname;
      const query = Object.fromEntries(url.searchParams.entries());

      let out;
      if (pathname === '/api/health') {
        out = await handlers.handleHealth();
      } else if (pathname === '/api/conversations') {
        out = await handlers.handleConversations(query);
      } else if (pathname === '/api/context') {
        out = await handlers.handleContext(query);
      } else {
        out = handlers.handleStatic(pathname);
      }

      res.writeHead(out.status, {
        'Content-Type': out.contentType,
        ...(out.headers || {}),
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(out.body);
      }
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE_HEADERS });
      res.end(JSON.stringify({ error: 'internal_error', message: String(err?.message || err) }));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    server,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

async function startWithSidecarSdk(sdk) {
  const { SidecarApp, Response } = sdk;
  const app = new SidecarApp();

  const SDK_STATIC = {
    '/styles.css': [join(WEB_DIR, 'styles.css'), 'text/css', false],
    '/bees.js': [join(WEB_DIR, 'bees.js'), 'application/javascript', false],
    '/app.js': [join(WEB_DIR, 'app.js'), 'application/javascript', false],
    '/logo.png': [LOGO_PATH, 'image/png', true],
  };

  app.page('/', () => {
    const asset = readStaticAsset('/');
    return asset ? asset.body : '<!doctype html><html><body><p>Context Hive web assets not found.</p></body></html>';
  });

  for (const [route, [filePath, contentType, binary]] of Object.entries(SDK_STATIC)) {
    app.api(
      route,
      () => {
        if (!existsSync(filePath)) return new Response('not found', { status: 404 });
        const body = binary ? readFileSync(filePath) : readFileSync(filePath, 'utf-8');
        return new Response(body, { contentType, headers: NO_STORE_HEADERS });
      },
      'GET',
    );
  }

  app.api(
    '/api/health',
    () => ({
      ok: true,
      plugin: 'context-hive',
      sidecar: 'context_hive',
      mode: 'sidecar_sdk',
      nodeVersion: process.version,
      appDataDirs: findAppDataDirs(process.env),
      lsConfigured: isLsConfigured(process.env),
    }),
    'GET',
  );

  app.api(
    '/api/conversations',
    (data) => {
      try {
        const limit = Number(data?.limit) || 20;
        return buildConversationsListSync({ limit });
      } catch (err) {
        console.error('[context_hive] /api/conversations error:', err);
        return { conversations: [], error: String(err?.message || err) };
      }
    },
    'GET',
  );

  app.api(
    '/api/context',
    (data) => {
      try {
        const query = data && typeof data === 'object' ? data : {};
        const conversationId =
          typeof query.conversationId === 'string' && query.conversationId.trim()
            ? query.conversationId.trim()
            : (app.config?.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '');
        const etag = typeof query.etag === 'string' ? query.etag : '';
        const force = query.force === '1' || query.force === 'true';

        const res = buildContextSnapshotSync({
          conversationId,
          etag,
          force,
        });
        if (res.status !== 200) {
          return new Response(JSON.stringify(res.body), {
            status: res.status,
            contentType: 'application/json',
          });
        }
        return res.body;
      } catch (err) {
        console.error('[context_hive] /api/context error:', err);
        return new Response(
          JSON.stringify({ error: 'internal_error', message: String(err?.message || err) }),
          { status: 500, contentType: 'application/json' },
        );
      }
    },
    'GET',
  );

  console.log(`[context_hive] started (sync sidecar_sdk), app data dirs: ${findAppDataDirs().join(', ') || '(none)'}`);
  app.run();
}

function parsePortArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    if (argv[i].startsWith('--port=')) {
      const n = Number(argv[i].slice('--port='.length));
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  const envPort = Number(process.env.PORT);
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 4173;
}

const isEntrypoint =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  const forceStandalone =
    process.argv.includes('--standalone') || process.env.CONTEXT_HIVE_STANDALONE === '1';

  let sdk = null;
  if (!forceStandalone) {
    try {
      sdk = await import('sidecar_sdk');
    } catch {
      sdk = null;
    }
  }

  if (sdk?.SidecarApp) {
    await startWithSidecarSdk(sdk);
  } else {
    const port = parsePortArg(process.argv.slice(2));
    const srv = await startStandaloneServer({ port });
    console.log(`[context_hive] standalone preview listening at ${srv.url}`);
  }
}
