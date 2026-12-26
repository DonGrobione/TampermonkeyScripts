// Offline tests for MangaDex/UpdateFilter.user.js against a stand-in for the
// MangaDex latest updates list, with a mocked reading status API

const { test, expect } = require('@playwright/test');
const { InjectUserscript, MockSite, TrackErrors } = require('../helpers/userscript');

const SCRIPT = 'MangaDex/UpdateFilter.user.js';

const ORIGIN = 'https://mangadex.org';
const API_HOST = 'api.mangadex.org';
const TOKEN = 'test-access-token';

const DROPPED_ID = '11111111-1111-4111-8111-111111111111';
const READING_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

// loggedIn: puts an OIDC user object with an access token into localStorage
// values:   initial GM storage
async function OpenLatest(page, { loggedIn = true, values = {}, path = '/titles/latest' } = {}) {

    await MockSite(page, {
        origin: ORIGIN,
        fixturesDir: 'mangadex',
        pages: { '/titles/latest': 'latest.html', '/title/other': 'latest.html' },
    });

    const apiRequests = [];

    // Registered after MockSite, so it takes precedence over its blocking route
    await page.route(url => url.host === API_HOST, route => {

        const request = route.request();
        apiRequests.push({ url: request.url(), authorization: request.headers()['authorization'] });

        const headers = { 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Headers': 'authorization' };

        if (request.method() === 'OPTIONS') {
            return route.fulfill({ status: 204, headers });
        }

        if (request.headers()['authorization'] !== `Bearer ${TOKEN}`) {
            return route.fulfill({ status: 401, headers, contentType: 'application/json', body: '{"result":"error"}' });
        }

        return route.fulfill({
            headers,
            contentType: 'application/json',
            body: JSON.stringify({ result: 'ok', statuses: { [DROPPED_ID]: 'dropped', [READING_ID]: 'reading', [OTHER_ID]: 'completed' } }),
        });
    });

    const errors = TrackErrors(page);

    await page.goto(ORIGIN + path, { waitUntil: 'load' });

    if (loggedIn) {
        await page.evaluate(token => {
            localStorage.setItem('oidc.user:https://auth.mangadex.org/realms/mangadex:mangadex-frontend-stable', JSON.stringify({
                access_token: token,
                expires_at: Math.floor(Date.now() / 1000) + 900,
            }));
        }, TOKEN);
    }

    await InjectUserscript(page, { script: SCRIPT, values });

    return { errors, apiRequests };
}

test('hides the whole entry of a dropped title, keeps the others', async ({ page }) => {

    const { errors, apiRequests } = await OpenLatest(page, { values: { readingMode: 'dim' } });

    await expect(page.locator('#group-dropped')).toBeHidden();
    await expect(page.locator('#group-reading')).toBeVisible();
    await expect(page.locator('#group-other')).toBeVisible();
    await expect(page.locator('#feed')).toBeVisible();

    expect(apiRequests.filter(request => request.authorization).map(request => request.url))
        .toEqual(['https://api.mangadex.org/manga/status']);
    expect(errors).toEqual([]);

    const stored = await page.evaluate(() => window.__gmStore.dropped.ids);
    expect(stored).toEqual([DROPPED_ID]);
});

test('dim mode fades the entry instead of hiding it', async ({ page }) => {

    await OpenLatest(page, { values: { droppedMode: 'dim' } });

    const group = page.locator('#group-dropped');
    await expect(group).toHaveClass(/tm-mangadex-filtered-dimmed/);
    await expect(group).toBeVisible();
});

test('hides titles with the status reading by default', async ({ page }) => {

    const { errors } = await OpenLatest(page);

    await expect(page.locator('#group-reading')).toBeHidden();
    await expect(page.locator('#group-dropped')).toBeHidden();
    await expect(page.locator('#group-other')).toBeVisible();
    expect(errors).toEqual([]);
});

test('Reading Titles switches between hide and dim without affecting dropped titles', async ({ page }) => {

    page.on('dialog', dialog => dialog.accept());
    await OpenLatest(page);

    const reading = page.locator('#group-reading');
    const dropped = page.locator('#group-dropped');
    const Toggle = () => page.evaluate(() => window.__gmMenu.find(entry => entry.name.startsWith('Reading Titles:')).callback());

    await expect(reading).toBeHidden();

    await Toggle();
    await expect(reading).toBeVisible();
    await expect(reading).toHaveClass(/tm-mangadex-filtered-dimmed/);
    await expect(reading).toHaveAttribute('data-tm-filtered-label', 'Reading');
    await expect(dropped).toBeHidden();

    await Toggle();
    await expect(reading).toBeHidden();
    expect(await page.evaluate(() => window.__gmStore.readingMode)).toBe('hide');
});

test('uses the stored list without a login and without asking the API', async ({ page }) => {

    const { apiRequests } = await OpenLatest(page, {
        loggedIn: false,
        values: { dropped: { ids: [OTHER_ID], t: Date.now() } },
    });

    await expect(page.locator('#group-other')).toBeHidden();
    await expect(page.locator('#group-dropped')).toBeVisible();
    expect(apiRequests).toEqual([]);
});

test('refreshes a stale stored list and restores titles no longer dropped', async ({ page }) => {

    await OpenLatest(page, { values: { readingMode: 'dim', dropped: { ids: [READING_ID], t: 0 } } });

    await expect(page.locator('#group-dropped')).toBeHidden();
    await expect(page.locator('#group-reading')).toBeVisible();
});

test('handles entries added later', async ({ page }) => {

    await OpenLatest(page, { values: { readingMode: 'dim' } });
    await expect(page.locator('#group-dropped')).toBeHidden();

    await page.evaluate(id => {
        const group = document.createElement('div');
        group.id = 'group-late';
        group.innerHTML = `<a href="/title/${id}/dropped-manga">Dropped Manga</a><div><a href="/chapter/x">Ch. 12</a></div>`;
        document.getElementById('feed').append(group);
    }, DROPPED_ID);

    await expect(page.locator('#group-late')).toBeHidden();
    await expect(page.locator('#group-reading')).toBeVisible();
});

test('does nothing outside the latest updates list', async ({ page }) => {

    await OpenLatest(page, { path: '/title/other' });
    await page.waitForTimeout(500);

    await expect(page.locator('#group-dropped')).toBeVisible();
});

test('uses GM_xmlhttpRequest, which passes the bot check a fetch does not', async ({ page }) => {

    // The API stand-in answers 403 (bot check) unless the request carries a
    // marker header that only the GM_xmlhttpRequest stand-in adds
    await MockSite(page, {
        origin: ORIGIN,
        fixturesDir: 'mangadex',
        pages: { '/titles/latest': 'latest.html' },
    });

    await page.route(url => url.host === API_HOST, route => {

        const request = route.request();
        const headers = {
            'Access-Control-Allow-Origin': ORIGIN,
            'Access-Control-Allow-Headers': 'authorization, x-test-gm',
        };

        if (request.method() === 'OPTIONS') {
            return route.fulfill({ status: 204, headers });
        }

        if (request.headers()['x-test-gm'] !== '1') {
            return route.fulfill({ status: 403, headers, body: 'Bot check' });
        }

        return route.fulfill({
            headers,
            contentType: 'application/json',
            body: JSON.stringify({ result: 'ok', statuses: { [DROPPED_ID]: 'dropped', [READING_ID]: 'reading', [OTHER_ID]: 'completed' } }),
        });
    });

    await page.goto(ORIGIN + '/titles/latest', { waitUntil: 'load' });

    await page.evaluate(token => {
        localStorage.setItem('oidc.user:test', JSON.stringify({ access_token: token }));

        window.GM_xmlhttpRequest = details => {
            fetch(details.url, { headers: { ...details.headers, 'x-test-gm': '1' } })
                .then(async response => details.onload({ status: response.status, responseText: await response.text() }))
                .catch(() => details.onerror());
        };
    }, TOKEN);

    await InjectUserscript(page, { script: SCRIPT, values: { readingMode: 'dim' } });

    await expect(page.locator('#group-dropped')).toBeHidden();
    await expect(page.locator('#group-reading')).toBeVisible();
});
