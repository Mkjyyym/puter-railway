#!/usr/bin/env node
/*
 * orchestrator.js — Puter on Railway (single domain, single container).
 *
 * Boot sequence:
 *   1. Resolve the public domain (RAILWAY_PUBLIC_DOMAIN / PUTER_DOMAIN) and
 *      write /etc/puter/config.json (persisted secrets, sqlite DB, fauxqs S3).
 *   2. Spawn the Puter backend on an internal port, mirroring its logs to
 *      stdout (Railway) and to /tmp/puter.log (for the bootstrap password).
 *   3. Wait for /healthcheck, then:
 *        - create the configured user account (default: RTQ_67),
 *        - promote it to the admin group,
 *        - register the "Everything" apps in the App Library.
 *   4. Serve a reverse proxy on the public port. `/api/*` is forwarded with
 *      Host `api.<domain>` (Puter routes API routes by subdomain), everything
 *      else keeps Host `<domain>` (GUI + static SDK). This makes the desktop
 *      fully functional on a single domain — no wildcard DNS required.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

import { createProxy } from './proxy.js';
import { ensureAccount } from './setup-account.mjs';
import {
    registerEverythingApps,
    promoteToAdmin,
    confirmAccountEmail,
} from './register-apps.mjs';

const PUTER_HOME = '/opt/puter';
const S3_PORT = Number(process.env.PUTER_S3_PORT || 4566);
const INTERNAL_PORT = Number(process.env.PUTER_INTERNAL_PORT || 4200);
const PUBLIC_PORT = Number(process.env.PORT || 4100);

const ADMIN_GROUP_UID = 'ca342a5e-b13d-4dee-9048-58b11a57cc55';

const log = (...args) =>
    console.log('[orchestrator]', ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── domain / protocol ────────────────────────────────────────────────

function resolveDomain() {
    let d = process.env.PUTER_DOMAIN || process.env.RAILWAY_PUBLIC_DOMAIN || '';
    d = d.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (d) return d;
    log(
        'no PUTER_DOMAIN / RAILWAY_PUBLIC_DOMAIN set — falling back to ' +
            '"localhost" (fine for local runs, set a Railway domain for public use)',
    );
    return 'localhost';
}

const DOMAIN = resolveDomain();
const IS_LOCAL =
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(DOMAIN) ||
    DOMAIN.endsWith('.localhost');
const PROTOCOL = process.env.PUTER_PROTOCOL || (IS_LOCAL ? 'http' : 'https');
const PUB_PORT = Number(process.env.PUTER_PUB_PORT) ||
    (PROTOCOL === 'https' ? 443 : 80);
const ORIGIN =
    `${PROTOCOL}://${DOMAIN}` +
    ((PROTOCOL === 'https' && PUB_PORT === 443) ||
    (PROTOCOL === 'http' && PUB_PORT === 80)
        ? ''
        : `:${PUB_PORT}`);

// ── data dir / secrets ───────────────────────────────────────────────

function resolveDataDir() {
    const candidates = [
        process.env.PUTER_DATA_DIR,
        '/data',
        path.join(PUTER_HOME, 'volatile/runtime'),
    ].filter(Boolean);
    for (const dir of candidates) {
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.accessSync(dir, fs.constants.W_OK);
            return dir;
        } catch {
            /* try next */
        }
    }
    throw new Error('no writable data directory found');
}

function loadSecrets(dataDir) {
    const file = path.join(dataDir, 'puter-secrets.json');
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        /* first boot */
    }
    const secrets = {
        jwt_secret_v2: crypto.randomBytes(64).toString('hex'),
        url_signature_secret: crypto.randomBytes(64).toString('hex'),
    };
    try {
        fs.writeFileSync(file, JSON.stringify(secrets, null, 2));
        log(`generated secrets → ${file}`);
    } catch (e) {
        log(`warning: could not persist secrets (${e.message}) — ` +
            'sessions will be invalidated on restart');
    }
    return secrets;
}

// ── config.json ──────────────────────────────────────────────────────

// AI providers: only enabled when the matching API key env var is set.
function buildProviders() {
    const map = {
        OPENAI_API_KEY: ['openai-completion', 'openai-image-generation'],
        ANTHROPIC_API_KEY: ['claude'],
        GEMINI_API_KEY: ['gemini'],
        XAI_API_KEY: ['xai'],
        OPENROUTER_API_KEY: ['openrouter'],
        MISTRAL_API_KEY: ['mistral'],
        DEEPSEEK_API_KEY: ['deepseek'],
    };
    const providers = { ollama: { enabled: false } };
    for (const [envName, ids] of Object.entries(map)) {
        const key = process.env[envName];
        if (!key) continue;
        for (const id of ids) providers[id] = { apiKey: key };
    }
    return providers;
}

function writeConfig(dataDir, secrets) {
    const configPath =
        process.env.PUTER_CONFIG_PATH || '/etc/puter/config.json';
    const config = {
        config_name: 'railway-selfhost',
        env: 'prod',

        // puter listens here; the proxy on the public port forwards to it
        port: INTERNAL_PORT,

        protocol: PROTOCOL,
        pub_port: PUB_PORT,
        domain: DOMAIN,
        origin: ORIGIN,
        api_base_url: `${ORIGIN}/api`,

        // Keep the hosting domains on their own subdomains — they must NOT
        // equal `domain`, or every `api.*` request would be treated as a
        // user-hosted site.
        static_hosting_domain: `site.${DOMAIN}`,
        static_hosting_domain_alt: `host.${DOMAIN}`,
        private_app_hosting_domain: `app.${DOMAIN}`,
        private_app_hosting_domain_alt: `dev.${DOMAIN}`,

        // accept Host: <domain> and Host: api.<domain> (set by the proxy)
        allow_all_host_values: true,
        allow_no_host_header: true,

        jwt_secret_v2: secrets.jwt_secret_v2,
        url_signature_secret: secrets.url_signature_secret,

        // load the SDK from this instance instead of js.puter.com
        gui_puterjs_bundle: '/sdk/puter.js',

        // self-host: no paid plans, never refuse metered operations
        unlimitedMetering: true,
        meteringEnforcement: { subscriptions: false },

        // do not probe a local Ollama that isn't there
        providers: buildProviders(),

        // Railway edge terminates TLS → one proxy hop
        trust_proxy: 1,

        no_browser_launch: true,
        no_devwatch: true,

        database: {
            engine: 'sqlite',
            path: path.join(dataDir, 'puter.sqlite'),
        },
        // Object storage: an S3 server (fauxqs) the orchestrator runs on a
        // private port. Presigned browser upload/download URLs must point at
        // the public origin (127.0.0.1 is unreachable from a browser), so
        // they use `<origin>/s3`, which the proxy forwards to that server.
        s3: {
            s3Config: {
                endpoint: `http://127.0.0.1:${S3_PORT}`,
                publicEndpoint: `${ORIGIN}/s3`,
                accessKeyId: 'fakeAccessKeyId',
                secretAccessKey: 'fakeSecretAccessKey',
                region: 'us-west-2',
                forcePathStyle: true,
            },
        },
    };

    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
    log(`wrote ${configPath}`);
    log(`  domain       : ${DOMAIN}`);
    log(`  origin       : ${ORIGIN}`);
    log(`  api_base_url : ${config.api_base_url}`);
    log(`  database     : ${config.database.path}`);
    return config;
}

// ── puter process (logs → stdout + file) ─────────────────────────────

const LOG_FILE = '/tmp/puter.log';
let capturedLog = '';

function spawnPuter() {
    fs.writeFileSync(LOG_FILE, '');
    const child = spawn(
        'node',
        ['-r', './dist/src/backend/telemetry.js', './dist/src/backend/index.js'],
        {
            cwd: PUTER_HOME,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: process.env,
        },
    );
    const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
    const onChunk = (d) => {
        process.stdout.write(d);
        logStream.write(d);
        capturedLog += d;
        if (capturedLog.length > 4_000_000) {
            capturedLog = capturedLog.slice(-2_000_000);
        }
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.on('exit', (code, signal) => {
        log(`puter backend exited (code=${code} signal=${signal}) — stopping`);
        process.exit(code ?? 1);
    });
    return child;
}

// ── http helpers (explicit Host header control) ──────────────────────

async function request(method, urlPath, { host, body, headers = {}, port = INTERNAL_PORT } = {}) {
    const { default: http } = await import('node:http');
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: '127.0.0.1',
                port,
                path: urlPath,
                method,
                headers: {
                    host,
                    // mimic what the public proxy sends (Railway edge → proxy)
                    'x-forwarded-host': host,
                    'x-forwarded-proto': PROTOCOL,
                    origin: ORIGIN,
                    ...(body !== undefined
                        ? { 'content-type': 'application/json' }
                        : {}),
                    ...headers,
                },
            },
            (res) => {
                let data = '';
                res.on('data', (c) => (data += c));
                res.on('end', () => {
                    let json = null;
                    try {
                        json = JSON.parse(data);
                    } catch {
                        /* non-JSON */
                    }
                    resolve({ status: res.statusCode, json, text: data });
                });
            },
        );
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

async function waitForHealth(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const hosts = [DOMAIN, `api.${DOMAIN}`];
    log(`waiting for puter to become healthy (up to ${timeoutMs / 1000}s)…`);
    while (Date.now() < deadline) {
        for (const host of hosts) {
            try {
                const res = await request('GET', '/healthcheck', { host });
                if (res.status === 200 || res.status === 207) {
                    log(`healthy via Host: ${host}`);
                    return;
                }
            } catch {
                /* not up yet */
            }
        }
        await sleep(2000);
    }
    throw new Error('puter did not become healthy in time — check the logs above');
}

async function waitForAdminPassword(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const m = capturedLog.match(/password for (\w+) is: (\S+)/);
        if (m) return { username: m[1], password: m[2] };
        await sleep(1000);
    }
    return null;
}

// ── main ─────────────────────────────────────────────────────────────

async function startS3(dataDir) {
    const req = createRequire(path.join(PUTER_HOME, 'package.json'));
    const { startFauxqs } = await import(pathToFileURL(req.resolve('fauxqs')).href);
    await startFauxqs({
        host: '127.0.0.1',
        port: S3_PORT,
        logger: false,
        dataDir: path.join(dataDir, 'fauxqs'),
        s3StorageDir: path.join(dataDir, 'fauxqs-s3'),
        init: { region: 'us-west-2', buckets: ['puter-local'] },
    });
    log(`s3 (fauxqs) listening on 127.0.0.1:${S3_PORT}`);
}

async function main() {
    const puter = spawnPuter();

    const shutdown = (signal) => {
        log(`received ${signal} — stopping puter backend`);
        puter.kill('SIGTERM');
        setTimeout(() => process.exit(0), 8000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    try {
        const dataDir = resolveDataDir();
        log(`data dir: ${dataDir}`);
        await startS3(dataDir);
        const secrets = loadSecrets(dataDir);
        writeConfig(dataDir, secrets);

        await waitForHealth(
            Number(process.env.PUTER_HEALTH_TIMEOUT_MS || 300_000),
        );

        createProxy({
            listenPort: PUBLIC_PORT,
            targetPort: INTERNAL_PORT,
            domain: DOMAIN,
            s3Port: S3_PORT,
        });
        log(
            `reverse proxy listening on 0.0.0.0:${PUBLIC_PORT} → 127.0.0.1:${INTERNAL_PORT}`,
        );

        // Account setup goes through the public proxy (same path a browser
        // takes), so api-subdomain routing behaves exactly as for users.
        const viaProxy = (method, urlPath, opts = {}) =>
            request(method, `/api${urlPath}`, {
                ...opts,
                host: DOMAIN,
                port: PUBLIC_PORT,
            });

        // /healthcheck answers before the api routes are mounted; wait until
        // /login stops returning 404 so account setup doesn't race the boot.
        for (let i = 0; i < 90; i++) {
            try {
                const probe = await viaProxy('POST', '/login', {
                    body: { username: '__probe__', password: '__probe__' },
                });
                if (probe.status !== 404 || probe.json?.message === 'Username not found.') {
                    log(`api routes ready (login probe → ${probe.status})`);
                    break;
                }
            } catch {
                /* proxy not accepting yet */
            }
            await sleep(2000);
        }

        const adminUsername = process.env.ADMIN_BOOTSTRAP_USERNAME || 'admin';
        const adminPassword = (
            await waitForAdminPassword(
                Number(process.env.PUTER_HEALTH_TIMEOUT_MS || 300_000),
            )
        )?.password;

        const account = {
            username: process.env.ADMIN_USERNAME || 'RTQ_67',
            password: process.env.ADMIN_PASSWORD || '@ROblox2011',
            email: process.env.ADMIN_EMAIL || 'rtq_67@puter.local',
        };

        if (!adminPassword) {
            log(
                'warning: could not read the bootstrap admin password from the logs — ' +
                    'the user account and admin promotion were skipped. The account can ' +
                    'still be created from the sign-up screen.',
            );
        } else {
            try {
                await ensureAccount({
                    request: viaProxy,
                    domain: DOMAIN,
                    apiHost: `api.${DOMAIN}`,
                    admin: { username: adminUsername, password: adminPassword },
                    account,
                });
                await confirmAccountEmail({
                    dbPath: path.join(dataDir, 'puter.sqlite'),
                    username: account.username,
                });
                await promoteToAdmin({
                    dbPath: path.join(dataDir, 'puter.sqlite'),
                    username: account.username,
                    adminGroupUid: ADMIN_GROUP_UID,
                });
            } catch (e) {
                log(`warning: account setup failed: ${e.message}`);
            }
        }

        try {
            await registerEverythingApps({
                dbPath: path.join(dataDir, 'puter.sqlite'),
                manifestPath: path.join(
                    PUTER_HOME,
                    'railway',
                    'apps-manifest.json',
                ),
            });
        } catch (e) {
            log(`warning: app registration failed: ${e.message}`);
        }

        log(`open ${ORIGIN} — sign in as ${account.username}`);
    } catch (e) {
        log(`fatal: ${e.message}`);
        process.exitCode = 1;
        throw e;
    }
}

export {
    resolveDomain,
    resolveDataDir,
    loadSecrets,
    writeConfig,
    waitForHealth,
    waitForAdminPassword,
    request,
};

// Only run the boot sequence when executed directly (not on import).
if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(process.argv[1]).href
) {
    main().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
