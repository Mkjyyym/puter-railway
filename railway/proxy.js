#!/usr/bin/env node
/*
 * proxy.js — single-domain reverse proxy for Puter on Railway.
 *
 * Puter routes by Host header: `api.<domain>` serves the API, the root
 * domain serves the GUI. Railway's default `*.up.railway.app` domains have
 * no wildcard DNS, so the browser can only ever reach one host. This proxy
 * bridges the gap:
 *
 *   /api/…  → forwarded to puter with Host `api.<domain>` (prefix stripped)
 *   /…      → forwarded with Host `<domain>` (GUI, SDK, static assets)
 *
 * WebSocket upgrades are tunneled the same way, so realtime keeps working.
 */

import http from 'node:http';

export function createProxy({ listenPort, targetPort, domain, s3Port = 4566 }) {
    const target = { host: '127.0.0.1', port: targetPort };

    const apiHost = `api.${domain}`;

    // Decide the upstream request shape for a request path.
    const route = (reqUrl) => {
        if (reqUrl === '/s3' || reqUrl.startsWith('/s3/')) {
            return {
                path: reqUrl.slice(3) || '/',
                host: `127.0.0.1:${s3Port}`,
                s3: true,
            };
        }
        const isApi = reqUrl === '/api' || reqUrl.startsWith('/api/');
        const path = isApi ? reqUrl.slice(4) || '/' : reqUrl;
        const host = isApi ? apiHost : domain;
        return { path, host };
    };

    const forward = (req, res, { path, host, s3 }, body) => {
        const headers = { ...req.headers, host, 'x-forwarded-host': host };
        if (body) headers['content-length'] = String(body.length);
        return new Promise((resolve) => {
            const upstream = http.request(
                {
                    ...(s3 ? { host: '127.0.0.1', port: s3Port } : target),
                    method: req.method,
                    path,
                    headers,
                },
                (upRes) => resolve(upRes),
            );
            upstream.on('error', (err) => resolve(err));
            if (body) upstream.end(body);
            else {
                // Stream the body through untouched (uploads, WebDAV, SSE, …).
                req.pipe(upstream);
                req.on('error', () => upstream.destroy());
            }
        });
    };

    const reply = (res, upRes) => {
        if (upRes instanceof Error) {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            res.writeHead(502, { 'content-type': 'text/plain' });
            res.end(`puter-railway proxy: upstream error: ${upRes.message}\n`);
            return;
        }
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
    };

    const readBody = (req) =>
        new Promise((resolve, reject) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => resolve(Buffer.concat(chunks)));
            req.on('error', reject);
        });

    const server = http.createServer(async (req, res) => {
        const routed = route(req.url);
        const isApi = routed.host === apiHost;
        const small =
            Number(req.headers['content-length'] || 0) <= 1024 * 1024 &&
            !req.headers['transfer-encoding'];

        // Puter serves some POST routes (/login, /signup, …) only on the
        // root domain and the rest only on api.<domain>. For small /api POSTs
        // try api.<domain> first and, on a 404, replay on the root domain.
        if (isApi && req.method === 'POST' && small) {
            const body = await readBody(req);
            const first = await forward(req, res, routed, body);
            if (!(first instanceof Error) && first.statusCode === 404) {
                first.resume();
                const second = await forward(
                    req,
                    res,
                    { path: routed.path, host: domain },
                    body,
                );
                reply(res, second);
                return;
            }
            reply(res, first);
            return;
        }

        let up = await forward(req, res, routed);

        // Puter redirects to hosting subdomains (e.g. the app-icons site
        // `puter-app-icons.site.<domain>`) that have no DNS on Railway's
        // default domain. Follow those redirects internally and serve the
        // result from the same origin.
        if (req.method === 'GET' || req.method === 'HEAD') {
            for (let hop = 0; hop < 3 && !(up instanceof Error); hop++) {
                const code = up.statusCode || 0;
                const loc = up.headers.location;
                if (code < 300 || code > 399 || !loc) break;
                let u;
                try {
                    u = new URL(loc, `https://${domain}`);
                } catch {
                    break;
                }
                if (!u.hostname.endsWith(`.${domain}`)) break;
                up.resume();
                up = await forward(
                    req,
                    res,
                    { path: u.pathname + u.search, host: u.hostname },
                );
            }
        }
        reply(res, up);
    });

    // WebSocket / socket upgrade tunneling.
    server.on('upgrade', (req, socket, head) => {
        const { path, host } = route(req.url);
        const headers = { ...req.headers, host, 'x-forwarded-host': host };

        const upstream = http.request({
            ...target,
            method: req.method,
            path,
            headers,
        });

        upstream.on('upgrade', (upRes, upSocket, upHead) => {
            const lines = [`HTTP/1.1 101 ${upRes.statusMessage || 'Switching Protocols'}`];
            for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
                const name = upRes.rawHeaders[i].toLowerCase();
                if (name === 'transfer-encoding' || name === 'content-length') continue;
                lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`);
            }
            socket.write(lines.join('\r\n') + '\r\n\r\n');
            socket.write(upHead);
            upSocket.write(head);

            upSocket.pipe(socket);
            socket.pipe(upSocket);

            const close = () => {
                socket.destroy();
                upSocket.destroy();
            };
            socket.on('error', close);
            upSocket.on('error', close);
            socket.on('close', close);
            upSocket.on('close', close);
        });

        upstream.on('response', (upRes) => {
            // upstream refused the upgrade — answer, then close
            socket.write(
                `HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}\r\n\r\n`,
            );
            socket.destroy();
        });

        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
        upstream.end();
    });

    server.listen(listenPort, '0.0.0.0');
    return server;
}
