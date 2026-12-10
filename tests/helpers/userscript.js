// Loads a userscript into a Playwright page without Tampermonkey: a small
// GM_* shim is injected together with the script source after the page has
// loaded, which matches @run-at document-idle

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

const IAP_CATEGORY_ID = 35;

function ReadUserscript(relativePath) {
    return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

// values: initial GM storage, e.g. { mode: 'dim', iapCache: {...} }
// source: optional replacement for the script source (used to check that
//         the tests catch regressions)
async function InjectUserscript(page, { script, values = {}, source } = {}) {

    const code = source !== undefined ? source : ReadUserscript(script);

    const shim = `
        window.__gmStore = ${JSON.stringify(values)};
        window.__gmMenu = [];
        window.GM_getValue = (key, fallback) =>
            key in window.__gmStore ? structuredClone(window.__gmStore[key]) : fallback;
        window.GM_setValue = (key, value) => { window.__gmStore[key] = structuredClone(value); };
        window.GM_deleteValue = key => { delete window.__gmStore[key]; };
        window.GM_registerMenuCommand = (name, callback) => { window.__gmMenu.push({ name, callback }); };
    `;

    await page.addScriptTag({ content: `${shim}\n${code}` });
}

// Serves fixture pages for store.steampowered.com and answers the
// appdetails API. iapAppIds lists the apps that report category 35.
// Returns the list of requested app ids
async function MockSteam(page, { pages, iapAppIds = [] }) {

    const requestedAppIds = [];

    await page.route('https://store.steampowered.com/**', route => {

        const url = new URL(route.request().url());

        if (url.pathname === '/api/appdetails') {
            const appId = url.searchParams.get('appids');
            requestedAppIds.push(appId);

            const categories = iapAppIds.includes(appId)
                ? [{ id: 2, description: 'Single-player' }, { id: IAP_CATEGORY_ID, description: 'In-App Purchases' }]
                : [{ id: 2, description: 'Single-player' }];

            return route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({ [appId]: { success: true, data: { categories } } }),
            });
        }

        const fixture = pages[url.pathname];
        if (!fixture) {
            return route.fulfill({ status: 404, body: 'Not mocked' });
        }

        return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: fs.readFileSync(path.join(FIXTURES_DIR, fixture), 'utf8'),
        });
    });

    // Fixtures must not depend on anything outside the mocked store
    await page.route(url => !url.hostname.endsWith('store.steampowered.com'), route => route.abort());

    return requestedAppIds;
}

// Collects uncaught errors and console errors of the page
function TrackErrors(page) {

    const errors = [];

    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
    page.on('console', message => {
        if (message.type() === 'error') {
            errors.push(`console: ${message.text()}`);
        }
    });

    return errors;
}

module.exports = { InjectUserscript, MockSteam, TrackErrors, ReadUserscript };
