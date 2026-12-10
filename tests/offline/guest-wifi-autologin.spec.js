// Offline tests for Audi/GuestWiFiAutologin.user.js against a copy of the
// Monzoon landing page

const { test, expect } = require('@playwright/test');
const { InjectUserscript, MockSite, TrackErrors, TrackLog } = require('../helpers/userscript');

const SCRIPT = 'Audi/GuestWiFiAutologin.user.js';

const ORIGIN = 'https://guest.monzoon.net';

// Opens the landing page. prepare runs in the page before the script is
// injected, to put the page into the state a test needs; arg is passed to it.
// Returns the bodies of the login form posts
async function OpenLanding(page, { prepare, arg } = {}) {

    const posts = [];

    await MockSite(page, {
        origin: ORIGIN,
        fixturesDir: 'monzoon',
        pages: { '/': 'login.html' },
        handle: (route, url) => {
            if (url.pathname !== '/login') {
                return undefined;
            }
            posts.push(route.request().postData());
            return route.fulfill({
                contentType: 'text/html; charset=utf-8',
                body: '<!DOCTYPE html><title>Connected</title><p id="connected">You are online</p>',
            });
        },
    });

    const errors = TrackErrors(page);
    const log = TrackLog(page, '[Monzoon AutoLogin]');

    await page.goto(ORIGIN + '/', { waitUntil: 'load' });

    if (prepare) {
        await page.evaluate(prepare, arg);
    }

    return { posts, errors, log };
}

test('ticks the terms checkbox and submits the login form', async ({ page }) => {

    const { posts, errors, log } = await OpenLanding(page);

    await InjectUserscript(page, { script: SCRIPT });

    await expect(page.locator('#connected')).toBeVisible();
    expect(posts).toHaveLength(1);

    // The checkbox was ticked when the form was sent
    const body = new URLSearchParams(posts[0]);
    expect(body.get('accTOS')).toBe('on');
    expect(body.get('zone')).toBe('guest');

    // The page's toggleTOS() throws, the script carries on regardless
    expect(log.some(line => line.includes('toggleTOS() failed'))).toBe(true);
    expect(errors).toEqual([]);
});

test('falls back to submitting the form when the button click does nothing', async ({ page }) => {

    const { posts, log } = await OpenLanding(page, {
        prepare: () => { document.getElementById('connectBu').type = 'button'; },
    });

    await InjectUserscript(page, { script: SCRIPT });

    await expect(page.locator('#connected')).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(new URLSearchParams(posts[0]).get('accTOS')).toBe('on');
    expect(log.some(line => line.includes('Fallback form submit executed'))).toBe(true);
});

test('waits for a landing page that renders late', async ({ page }) => {

    const { posts } = await OpenLanding(page, {
        prepare: () => {
            const form = document.getElementById('loginform');
            form.remove();
            setTimeout(() => document.getElementById('content').append(form), 1500);
        },
    });

    await InjectUserscript(page, { script: SCRIPT });

    await expect(page.locator('#connected')).toBeVisible();
    expect(posts).toHaveLength(1);
});

for (const message of ['Session already active', 'Could not find session']) {

    test(`does not log in when the page says "${message}"`, async ({ page }) => {

        const { posts, log } = await OpenLanding(page, {
            prepare: text => {
                const status = document.createElement('p');
                status.textContent = text;
                document.getElementById('content').prepend(status);
            },
            arg: message,
        });

        await InjectUserscript(page, { script: SCRIPT });

        await expect.poll(() => log.some(line => line.includes('Status message detected'))).toBe(true);
        await page.waitForTimeout(1000);

        expect(posts).toEqual([]);
        await expect(page.locator('#accTOS')).not.toBeChecked();
        await expect(page.locator('#connectBu')).toBeDisabled();
    });
}

test('runs only once when injected twice', async ({ page }) => {

    const { posts, log } = await OpenLanding(page, {
        // Keep the page in place, so a second run would have the chance to post again
        prepare: () => {
            document.getElementById('loginform').addEventListener('submit', event => event.preventDefault());
            HTMLFormElement.prototype.submit = function () { window.__fallbackSubmits = (window.__fallbackSubmits || 0) + 1; };
        },
    });

    await InjectUserscript(page, { script: SCRIPT });
    await InjectUserscript(page, { script: SCRIPT });

    await expect.poll(() => log.some(line => line.includes('Already executed'))).toBe(true);
    await page.waitForTimeout(1500);

    expect(posts).toEqual([]);
    expect(await page.evaluate(() => window.__fallbackSubmits)).toBe(1);
    expect(log.filter(line => line.includes('Click sent'))).toHaveLength(1);
});

test('gives up quietly when the landing page never appears', async ({ page }) => {

    await page.clock.install();

    const { posts, errors, log } = await OpenLanding(page, {
        prepare: () => document.getElementById('loginform').remove(),
    });

    await InjectUserscript(page, { script: SCRIPT });
    await page.clock.runFor(11000);

    await expect.poll(() => log.some(line => line.includes('Giving up'))).toBe(true);
    expect(posts).toEqual([]);
    expect(errors).toEqual([]);
});
