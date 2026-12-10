// Offline tests for ESP-Portal/ESP-Portal_name.user.js against a stand-in
// for the ESP portal page

const { test, expect } = require('@playwright/test');
const { InjectUserscript, MockSite, TrackErrors } = require('../helpers/userscript');

const SCRIPT = 'ESP-Portal/ESP-Portal_name.user.js';

const ORIGIN = 'https://www.esp-portal.com';
const TITLE = 'ESP Portal';

async function OpenPortal(page) {

    await MockSite(page, {
        origin: ORIGIN,
        fixturesDir: 'esp-portal',
        pages: { '/': 'portal.html' },
    });

    const errors = TrackErrors(page);

    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await expect(page).toHaveTitle('Anmeldung | ESP');

    await InjectUserscript(page, { script: SCRIPT });

    return { errors };
}

test('sets the fixed window title', async ({ page }) => {

    const { errors } = await OpenPortal(page);

    await expect(page).toHaveTitle(TITLE);
    expect(errors).toEqual([]);
});

test('restores the title when the page changes it', async ({ page }) => {

    await OpenPortal(page);
    await expect(page).toHaveTitle(TITLE);

    await page.evaluate(() => { document.title = 'Dashboard | ESP'; });

    await expect(page).toHaveTitle(TITLE);
});

test('restores the title when the page replaces the title element', async ({ page }) => {

    await OpenPortal(page);
    await expect(page).toHaveTitle(TITLE);

    await page.evaluate(() => {
        document.querySelector('title').remove();
        const title = document.createElement('title');
        title.textContent = 'Berichte | ESP';
        document.head.append(title);
    });

    await expect(page).toHaveTitle(TITLE);
});

test('does not keep rewriting a title that is already right', async ({ page }) => {

    await OpenPortal(page);
    await expect(page).toHaveTitle(TITLE);

    // Count changes to <head> for a moment: an observer that triggers itself
    // would show up here as a steady stream of mutations
    const mutations = await page.evaluate(() => new Promise(resolve => {
        let count = 0;
        const observer = new MutationObserver(records => { count += records.length; });
        observer.observe(document.head, { childList: true, subtree: true, characterData: true });
        setTimeout(() => { observer.disconnect(); resolve(count); }, 500);
    }));

    expect(mutations).toBe(0);
});
