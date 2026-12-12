// Offline tests for Steam/HideInGamePurchases.user.js against fixture pages
// with a mocked appdetails API

const { test, expect } = require('@playwright/test');
const { InjectUserscript, TrackErrors } = require('../helpers/userscript');
const { MockSteam } = require('../helpers/steam');

// HIDEIAP_SCRIPT allows running the tests against a modified copy, e.g. to
// check that a test really catches a regression
const SCRIPT = process.env.HIDEIAP_SCRIPT || 'Steam/HideInGamePurchases.user.js';

const STORE = 'https://store.steampowered.com';

const PAGES = {
    '/': 'home-takeover.html',
    '/app/230410/Warframe/': 'app-page.html',
    '/app/1002/Clean_Game/': 'app-page-clean.html',
    '/category/action/': 'category-page.html',
};

const TAKEOVER_PARTS = [
    '.menu_takeover_background',
    '.store_bg_overlay',
    '#takeover_videos',
    '.static_takeover_ctn',
    '.home_page_takeover_link',
];

const HIDDEN_CLASS = 'tm-steam-iap-hidden';
const DIMMED_CLASS = 'tm-steam-iap-dimmed';
const TAKEOVER_HIDDEN_CLASS = 'tm-steam-iap-takeover-hidden';
const TAKEOVER_DIMMED_CLASS = 'tm-steam-iap-takeover-dimmed';

// sessionId: sets Steam's sessionid cookie (only needed for auto-ignore)
async function OpenPage(page, pathname, { iapAppIds = [], values = {}, userData, sessionId } = {}) {

    const ignorePosts = [];
    const requestedAppIds = await MockSteam(page, { pages: PAGES, iapAppIds, userData, ignorePosts });
    const errors = TrackErrors(page);

    if (sessionId) {
        await page.context().addCookies([{ name: 'sessionid', value: sessionId, url: STORE }]);
    }

    await page.goto(STORE + pathname, { waitUntil: 'load' });
    await InjectUserscript(page, { script: SCRIPT, values });

    return { requestedAppIds, ignorePosts, errors };
}

test.describe('home page takeover', () => {

    test('takeover for a game with IAP is hidden completely in hide mode', async ({ page }) => {

        const { errors } = await OpenPage(page, '/', { iapAppIds: ['230410'], values: { mode: 'hide' } });

        await expect(page.locator('html')).toHaveClass(new RegExp(TAKEOVER_HIDDEN_CLASS));

        for (const part of TAKEOVER_PARTS) {
            await expect(page.locator(part), part).toHaveCSS('display', 'none');
        }

        // Regression 1.1.3: the sizer link must not be treated as a game tile
        await expect(page.locator('.home_page_takeover_sizer')).not.toHaveClass(new RegExp(HIDDEN_CLASS));

        // The store content moves up to where the banner was
        const top = await page.locator('#main_content').evaluate(element => element.getBoundingClientRect().top);
        expect(top).toBeLessThan(50);

        expect(errors).toEqual([]);
    });

    test('takeover for a game with IAP is dimmed in dim mode', async ({ page }) => {

        const { errors } = await OpenPage(page, '/', { iapAppIds: ['230410'], values: { mode: 'dim' } });

        await expect(page.locator('html')).toHaveClass(new RegExp(TAKEOVER_DIMMED_CLASS));
        await expect(page.locator('html')).not.toHaveClass(new RegExp(TAKEOVER_HIDDEN_CLASS));

        for (const part of TAKEOVER_PARTS) {
            await expect(page.locator(part), part).toHaveCSS('opacity', '0.25');
        }

        // Banner area keeps its height
        await expect(page.locator('.home_page_takeover_sizer')).toBeVisible();
        expect(errors).toEqual([]);
    });

    test('takeover for a game without IAP stays untouched', async ({ page }) => {

        const { requestedAppIds, errors } = await OpenPage(page, '/', { iapAppIds: [], values: { mode: 'hide' } });

        await expect.poll(() => requestedAppIds.includes('230410')).toBe(true);

        // Give the script time to apply the (negative) result
        await page.waitForTimeout(500);

        const rootClass = await page.locator('html').getAttribute('class') || '';
        expect(rootClass).not.toContain(TAKEOVER_HIDDEN_CLASS);
        expect(rootClass).not.toContain(TAKEOVER_DIMMED_CLASS);

        for (const part of TAKEOVER_PARTS) {
            // Some parts are empty or only hold absolutely positioned
            // children, Playwright would report them as hidden by size
            await expect(page.locator(part), part).not.toHaveCSS('display', 'none');
        }

        await expect(page.locator('.home_page_takeover_sizer')).not.toHaveClass(new RegExp(HIDDEN_CLASS));
        expect(errors).toEqual([]);
    });

    test('switching the mode in the menu switches the takeover', async ({ page }) => {

        await OpenPage(page, '/', { iapAppIds: ['230410'], values: { mode: 'hide' } });
        await expect(page.locator('html')).toHaveClass(new RegExp(TAKEOVER_HIDDEN_CLASS));

        // The menu command shows an alert, Playwright dismisses it
        page.on('dialog', dialog => dialog.dismiss());
        await page.evaluate(() => window.__gmMenu.find(entry => entry.name.startsWith('Mode:')).callback());

        await expect(page.locator('html')).toHaveClass(new RegExp(TAKEOVER_DIMMED_CLASS));
        await expect(page.locator('html')).not.toHaveClass(new RegExp(TAKEOVER_HIDDEN_CLASS));
        await expect(page.locator('.static_takeover_ctn')).not.toHaveCSS('display', 'none');
        await expect(page.locator('.static_takeover_ctn')).toHaveCSS('opacity', '0.25');
    });
});

test.describe('store tiles', () => {

    test('tiles with IAP are hidden, others stay visible', async ({ page }) => {

        const { requestedAppIds, errors } = await OpenPage(page, '/', {
            iapAppIds: ['230410', '1001', '1004'],
            values: { mode: 'hide' },
        });

        await expect(page.locator('#tile_iap')).toHaveClass(new RegExp(HIDDEN_CLASS));
        await expect(page.locator('#tile_iap')).toBeHidden();
        await expect(page.locator('#tile_outer')).toHaveClass(new RegExp(HIDDEN_CLASS));

        await expect.poll(() => requestedAppIds.includes('1002')).toBe(true);
        await page.waitForTimeout(500);

        await expect(page.locator('#tile_clean')).toBeVisible();
        await expect(page.locator('#tile_clean')).not.toHaveClass(new RegExp(HIDDEN_CLASS));

        // Bundles are left alone and never looked up
        await expect(page.locator('#tile_bundle')).toBeVisible();
        expect(requestedAppIds).not.toContain('1001,1003');

        // Only the outermost tile of a nested pair gets the class
        await expect(page.locator('#tile_inner')).not.toHaveClass(new RegExp(HIDDEN_CLASS));

        // Every app is looked up only once
        expect(requestedAppIds.length).toBe(new Set(requestedAppIds).size);
        expect(errors).toEqual([]);
    });

    test('tiles with IAP are dimmed in dim mode', async ({ page }) => {

        await OpenPage(page, '/', { iapAppIds: ['1001'], values: { mode: 'dim' } });

        await expect(page.locator('#tile_iap')).toHaveClass(new RegExp(DIMMED_CLASS));
        await expect(page.locator('#tile_iap')).toBeVisible();
        await expect(page.locator('#tile_iap')).toHaveCSS('opacity', '0.25');
    });

    test('cached results are applied without an API request', async ({ page }) => {

        const now = Date.now();
        const { requestedAppIds } = await OpenPage(page, '/', {
            iapAppIds: [],
            values: {
                mode: 'hide',
                iapCache: {
                    1001: { iap: true, t: now },
                    1002: { iap: false, t: now },
                    1004: { iap: false, t: now },
                    230410: { iap: false, t: now },
                },
            },
        });

        await expect(page.locator('#tile_iap')).toHaveClass(new RegExp(HIDDEN_CLASS));
        await page.waitForTimeout(500);
        expect(requestedAppIds).toEqual([]);
    });
});

test.describe('app page', () => {

    test('game with IAP shows a warning banner and is cached', async ({ page }) => {

        const { errors } = await OpenPage(page, '/app/230410/Warframe/', { values: { mode: 'hide' } });

        const banner = page.locator('.tm-steam-iap-banner');
        await expect(banner).toHaveCount(1);
        await expect(banner).toHaveText(/in-game purchases/);

        // Inserted directly after the app name
        const previousId = await banner.evaluate(element => element.previousElementSibling.id);
        expect(previousId).toBe('appHubAppName');

        await expect.poll(() => page.evaluate(() => window.__gmStore.iapCache && window.__gmStore.iapCache['230410']))
            .toMatchObject({ iap: true });

        expect(errors).toEqual([]);
    });

    test('game without IAP shows no banner', async ({ page }) => {

        await OpenPage(page, '/app/1002/Clean_Game/', { values: { mode: 'hide' } });

        await page.waitForTimeout(300);
        await expect(page.locator('.tm-steam-iap-banner')).toHaveCount(0);
    });
});

test.describe('React category page', () => {

    test('only the card of a game with IAP is hidden', async ({ page }) => {

        const { errors } = await OpenPage(page, '/category/action/', { iapAppIds: ['2001'], values: { mode: 'hide' } });

        await expect(page.locator('#card_iap')).toHaveClass(new RegExp(HIDDEN_CLASS));
        await expect(page.locator('#card_iap')).toBeHidden();

        await expect(page.locator('#list')).toBeVisible();
        await expect(page.locator('#card_clean')).toBeVisible();
        await expect(page.locator('#list')).not.toHaveClass(new RegExp(HIDDEN_CLASS));

        expect(errors).toEqual([]);
    });
});

test.describe('auto-ignore', () => {

    const SESSION_ID = 'test-session-123';
    const LOGGED_IN = { rgOwnedApps: [], rgWishlist: [], rgIgnoredApps: {} };

    test('is off by default and ignores nothing', async ({ page }) => {

        const { requestedAppIds, ignorePosts, errors } = await OpenPage(page, '/', {
            iapAppIds: ['230410', '1001', '1004'],
            userData: LOGGED_IN,
            sessionId: SESSION_ID,
        });

        await expect(page.locator('#tile_iap')).toHaveClass(new RegExp(HIDDEN_CLASS));
        await expect.poll(() => requestedAppIds.includes('1002')).toBe(true);
        await page.waitForTimeout(500);

        expect(ignorePosts).toEqual([]);
        expect(errors).toEqual([]);
    });

    test('adds games with IAP to the Steam ignore list', async ({ page }) => {

        const { requestedAppIds, ignorePosts, errors } = await OpenPage(page, '/', {
            iapAppIds: ['230410', '1001', '1004'],
            values: { mode: 'hide', autoIgnore: true },
            userData: LOGGED_IN,
            sessionId: SESSION_ID,
        });

        await expect.poll(() => ignorePosts.map(post => post.appid).sort()).toEqual(['1001', '1004', '230410']);
        await expect.poll(() => requestedAppIds.includes('1002')).toBe(true);
        await page.waitForTimeout(500);

        for (const post of ignorePosts) {
            expect(post).toMatchObject({ method: 'POST', sessionid: SESSION_ID, remove: '0' });
        }

        // Clean games are never ignored, no game is sent twice
        expect(ignorePosts.map(post => post.appid)).not.toContain('1002');
        expect(ignorePosts.length).toBe(3);

        // Remembered, so the next page load does not send them again
        await expect.poll(() => page.evaluate(() => Object.keys(window.__gmStore.autoIgnored || {}).sort()))
            .toEqual(['1001', '1004', '230410']);

        expect(errors).toEqual([]);
    });

    test('ignores the game of an app page with IAP', async ({ page }) => {

        const { ignorePosts } = await OpenPage(page, '/app/230410/Warframe/', {
            values: { autoIgnore: true },
            userData: LOGGED_IN,
            sessionId: SESSION_ID,
        });

        await expect.poll(() => ignorePosts.map(post => post.appid)).toEqual(['230410']);
    });

    test('skips owned, wishlisted, already ignored and remembered games', async ({ page }) => {

        const { requestedAppIds, ignorePosts, errors } = await OpenPage(page, '/', {
            iapAppIds: ['230410', '1001', '1004'],
            values: { autoIgnore: true, autoIgnored: { 230410: Date.now() } },
            userData: { rgOwnedApps: [1001], rgWishlist: [1004], rgIgnoredApps: {} },
            sessionId: SESSION_ID,
        });

        await expect.poll(() => requestedAppIds.includes('1002')).toBe(true);
        await page.waitForTimeout(1000);

        expect(ignorePosts).toEqual([]);
        expect(errors).toEqual([]);
    });

    test('games Steam already ignores are remembered without a request', async ({ page }) => {

        const { ignorePosts } = await OpenPage(page, '/app/230410/Warframe/', {
            values: { autoIgnore: true },
            userData: { ...LOGGED_IN, rgIgnoredApps: { 230410: 0 } },
            sessionId: SESSION_ID,
        });

        await expect.poll(() => page.evaluate(() => Object.keys(window.__gmStore.autoIgnored || {})))
            .toEqual(['230410']);
        expect(ignorePosts).toEqual([]);
    });

    test('does nothing when logged out', async ({ page }) => {

        const { ignorePosts, errors } = await OpenPage(page, '/app/230410/Warframe/', {
            values: { autoIgnore: true },
        });

        await expect(page.locator('.tm-steam-iap-banner')).toHaveCount(1);
        await page.waitForTimeout(500);

        expect(ignorePosts).toEqual([]);
        expect(errors).toEqual([]);
    });

    test('the menu command toggles the setting after confirmation', async ({ page }) => {

        await OpenPage(page, '/app/1002/Clean_Game/');

        page.on('dialog', dialog => dialog.accept());

        const Toggle = () => page.evaluate(
            () => window.__gmMenu.find(entry => entry.name.startsWith('Auto-ignore')).callback()
        );

        await Toggle();
        expect(await page.evaluate(() => window.__gmStore.autoIgnore)).toBe(true);

        await Toggle();
        expect(await page.evaluate(() => window.__gmStore.autoIgnore)).toBe(false);
    });
});
