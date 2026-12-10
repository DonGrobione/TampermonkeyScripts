// Generic helpers for loading a userscript into a Playwright page without
// Tampermonkey: a small GM_* shim is injected together with the script source
// after the page has loaded, which matches @run-at document-idle.
// Site-specific mocks live next to this file (e.g. steam.js)

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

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

function ReadFixture(fixturesDir, fixture) {
    return fs.readFileSync(path.join(FIXTURES_DIR, fixturesDir, fixture), 'utf8');
}

// Serves fixture pages for one origin and blocks every other request, so the
// tests never touch the network.
// origin:      e.g. 'https://store.steampowered.com'
// fixturesDir: subfolder of tests/fixtures
// pages:       { '/path/': 'file.html' }, matched by pathname
// handle:      optional (route, url) => promise | undefined, called first;
//              return a promise to take over the request (APIs, form posts)
async function MockSite(page, { origin, fixturesDir, pages, handle }) {

    const host = new URL(origin).host;

    await page.route(url => url.host !== host, route => route.abort());

    await page.route(url => url.host === host, route => {

        const url = new URL(route.request().url());

        if (handle) {
            const handled = handle(route, url);
            if (handled) {
                return handled;
            }
        }

        const fixture = pages[url.pathname];
        if (!fixture) {
            return route.fulfill({ status: 404, body: 'Not mocked' });
        }

        return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: ReadFixture(fixturesDir, fixture),
        });
    });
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

// Collects console.log lines of the page that start with prefix
function TrackLog(page, prefix) {

    const lines = [];

    page.on('console', message => {
        if (message.text().startsWith(prefix)) {
            lines.push(message.text());
        }
    });

    return lines;
}

module.exports = { InjectUserscript, MockSite, ReadUserscript, TrackErrors, TrackLog };
