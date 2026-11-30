/*
 * register-apps.mjs — registers "The Everything Project" apps in the Puter
 * App Library, directly in the SQLite database (INSERT OR IGNORE, so it is
 * idempotent and safe to run on every boot).
 *
 * The app entries point at the official hosted builds (e.g.
 * https://spreadsheet.puter.com/). When the desktop launches one of them,
 * the GUI appends a `puter.api_origin` URL parameter to the iframe URL and
 * the app's puter.js SDK talks to THIS instance — files, auth and KV all
 * land on your own server, not on puter.com.
 *
 * Apps come from railway/apps-manifest.json (generated from the
 * HeyPuter/everything README: title, description, category, icon).
 *
 * Also exposes promoteToAdmin() to add the configured account to Puter's
 * built-in admin group.
 *
 * CLI: node register-apps.mjs --db /data/puter.sqlite [--manifest …]
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const log = (...args) => console.log('[register-apps]', ...args);

const PUTER_HOME = '/opt/puter';

// Deterministic uid: stable across boots so INSERT OR IGNORE is idempotent.
function appUid(name) {
    const hash = crypto.createHash('sha1').update(`everything:${name}`).digest('hex');
    return `app-${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

function openDatabase(dbPath) {
    if (!fs.existsSync(dbPath)) {
        throw new Error(`database not found at ${dbPath} — is puter running?`);
    }
    // better-sqlite3 ships with Puter's backend dependencies in the image;
    // locally it resolves from the project's own node_modules (dev testing).
    let Database;
    try {
        Database = createRequire(import.meta.url)('better-sqlite3');
    } catch {
        Database = createRequire(`${PUTER_HOME}/package.json`)('better-sqlite3');
    }
    const db = new Database(dbPath);
    db.pragma('busy_timeout = 10000');
    return db;
}

export async function registerEverythingApps({ dbPath, manifestPath }) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const db = openDatabase(dbPath);

    const hasAppsTable = db
        .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='apps'",
        )
        .get();
    if (!hasAppsTable) {
        db.close();
        throw new Error('the `apps` table does not exist yet (schema not applied?)');
    }

    // Owner = the bootstrap admin user (id 1 on a fresh instance).
    const ownerRow = db
        .prepare("SELECT id FROM user WHERE username = 'admin'")
        .get();
    const ownerId = ownerRow?.id ?? 1;

    const insert = db.prepare(`
        INSERT OR IGNORE INTO "apps" (
            "uid", "owner_user_id", "icon", "name", "title", "description",
            "godmode", "maximize_on_start", "index_url",
            "approved_for_listing", "approved_for_opening_items",
            "approved_for_incentive_program", "tags", "app_owner"
        ) VALUES (
            @uid, @owner_user_id, @icon, @name, @title, @description,
            0, 0, @index_url,
            1, 1,
            0, @tags, NULL
        )
    `);

    let inserted = 0;
    let existing = 0;
    for (const app of manifest) {
        const result = insert.run({
            uid: appUid(app.name),
            owner_user_id: ownerId,
            icon: app.icon || null,
            name: app.name,
            title: app.title,
            description: app.description,
            index_url: app.index_url,
            tags: app.category || 'Everything',
        });
        if (result.changes > 0) inserted++;
        else existing++;
    }

    const total = db
        .prepare("SELECT COUNT(*) AS n FROM apps WHERE index_url LIKE 'https://%.puter.com/%' AND tags IS NOT NULL")
        .get();

    db.close();
    log(`everything apps: ${inserted} newly registered, ${existing} already present`);
    log(`apps table now has ${total.n} Everything entries`);
}

export async function promoteToAdmin({ dbPath, username, adminGroupUid }) {
    const db = openDatabase(dbPath);

    const user = db
        .prepare('SELECT id FROM user WHERE username = ?')
        .get(username);
    const group = db
        .prepare('SELECT id FROM "group" WHERE uid = ?')
        .get(adminGroupUid);

    if (!user) {
        db.close();
        throw new Error(`user "${username}" not found`);
    }
    if (!group) {
        db.close();
        throw new Error(`admin group (${adminGroupUid}) not found`);
    }

    const result = db
        .prepare(
            `INSERT OR IGNORE INTO "jct_user_group" ("user_id", "group_id")
             VALUES (?, ?)`,
        )
        .run(user.id, group.id);

    db.close();
    if (result.changes > 0) {
        log(`user "${username}" added to the admin group ✓`);
    } else {
        log(`user "${username}" is already in the admin group`);
    }
}

// ── CLI ──────────────────────────────────────────────────────────────
if (import.meta.url === `file://${process.argv[1]}`) {
    const args = process.argv.slice(2);
    const get = (flag, fallback) => {
        const i = args.indexOf(flag);
        return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
    };
    const dbPath = get('--db', '/data/puter.sqlite');
    const manifestPath = get(
        '--manifest',
        `${PUTER_HOME}/railway/apps-manifest.json`,
    );
    registerEverythingApps({ dbPath, manifestPath })
        .then(() => log('done'))
        .catch((e) => {
            console.error(e);
            process.exit(1);
        });
}

// No mail transport on a self-hosted Railway box, so the signup confirmation
// code can never be delivered. Mark the configured account as confirmed.
export async function confirmAccountEmail({ dbPath, username }) {
    const db = openDatabase(dbPath);
    const result = db
        .prepare(
            'UPDATE user SET email_confirmed = 1, requires_email_confirmation = 0 WHERE username = ? AND (email_confirmed = 0 OR requires_email_confirmation = 1)',
        )
        .run(username);
    db.close();
    if (result.changes > 0) log(`email marked confirmed for "${username}" ✓`);
}
