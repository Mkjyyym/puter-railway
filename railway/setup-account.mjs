/*
 * setup-account.mjs — creates the configured user account on a fresh
 * self-hosted Puter instance.
 *
 * How it works:
 *   1. Log in as the auto-provisioned `admin` user with the temporary
 *      bootstrap password that Puter prints to its stdout on every boot
 *      until the password is rotated.
 *   2. POST /signup with the configured account (default RTQ_67 /
 *      @ROblox2011). No `Origin` header is sent, which is what the GUI's
 *      own cross-origin gate expects from non-browser callers.
 *   3. If the username already exists, verify the configured password
 *      actually logs in; if it does, the instance keeps working as is.
 *
 * Captcha is disabled in the generated config, so the signup route's
 * captcha gate is a no-op.
 */

const log = (...args) => console.log('[setup-account]', ...args);

export async function ensureAccount({ request, domain, apiHost, admin, account }) {
    // 1 — log in as bootstrap admin (ignore failures: only needed for logging)
    let adminToken = null;
    try {
        const res = await request('POST', '/login', {
            host: apiHost,
            body: { username: admin.username, password: admin.password },
        });
        if (res.status === 200 && res.json?.token) {
            adminToken = res.json.token;
            log(`logged in as bootstrap admin "${admin.username}"`);
        } else {
            log(`bootstrap admin login returned ${res.status} — continuing`);
        }
    } catch (e) {
        log(`bootstrap admin login failed: ${e.message} — continuing`);
    }

    // 2 — create the configured account
    let status = null;
    try {
        const res = await request('POST', '/signup', {
            host: apiHost,
            body: {
                username: account.username,
                password: account.password,
                email: account.email,
            },
        });
        status = res.status;
        if (res.status === 200 && res.json?.token) {
            log(`account "${account.username}" created ✓`);
        } else if (
            res.status === 400 &&
            res.json?.legacyCode === 'username_already_in_use'
        ) {
            log(`account "${account.username}" already exists — verifying password`);
        } else {
            log(
                `signup returned ${res.status}: ${res.text?.slice(0, 300)}`,
            );
        }
    } catch (e) {
        log(`signup request failed: ${e.message}`);
    }

    // 3 — verify the configured credentials actually log in
    try {
        const res = await request('POST', '/login', {
            host: apiHost,
            body: { username: account.username, password: account.password },
        });
        if (res.status === 200 && res.json?.token) {
            log(`login as "${account.username}" verified ✓`);
            return { ok: true, created: status === 200, token: res.json.token };
        }
        log(
            `warning: could not log in as "${account.username}" (${res.status}) — ` +
                'if this account existed before with a different password, ' +
                'change ADMIN_PASSWORD to match it, or reset the password in the GUI.',
        );
        return { ok: false, created: false, token: adminToken };
    } catch (e) {
        log(`verification login failed: ${e.message}`);
        return { ok: false, created: false, token: adminToken };
    }
}
