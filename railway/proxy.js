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

export function createProxy({ listenPort, targetPort, domain }) {
    const target = { host: '127.0.0.1', port: targetPort };

    const apiHost = `api.${domain}`;

    // Decide the upstream request shape for a request path.
    const route = (reqUrl) => {
        const isApi = reqUrl === '/api' || reqUrl.startsWith('/api/');
        const path = isApi ? reqUrl.slice(4) || '/' : reqUrl;
        const host = isApi ? apiHost : domain;
        return { path, host };
    };

    const server = http.createServer((req, res) => {
        const { path, host } = route(req.url);
        const headers = { ...req.headers, host, 'x-forwarded-host': host };

        const upstream = http.request(
            { ...target, method: req.method, path, headers },
            (upRes) => {
                res.writeHead(upRes.statusCode || 502, upRes.headers);
                upRes.pipe(res);
            },
        );

        upstream.on('error', (err) => {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            res.writeHead(502, { 'content-type': 'text/plain' });
            res.end(`puter-railway proxy: upstream error: ${err.message}\n`);
        });

        // Stream the body through untouched (uploads, WebDAV, SSE, …).
        req.pipe(upstream);
        req.on('error', () => upstream.destroy());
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
