// Live smoke test against the real Steam store. Steam's content changes all
// the time, so only stable properties are checked; the screenshots are meant
// for a visual check

const { test, expect } = require('@playwright/test');
const { InjectUserscript, TrackErrors } = require('../helpers/userscript');

const SCRIPT = process.env.HIDEIAP_SCRIPT || 'Steam/HideInGamePurchases.user.js';

const IAP_CATEGORY_ID = 35;

function CollectScriptLog(page) {

    const lines = [];
    page.on('console', message => {
        if (message.text().startsWith('[Steam HideIAP]')) {
            lines.push(`${message.type()}: ${message.text()}`);
        }
    });

    return lines;
}

async function HasIap(request, appId) {

    const response = await request.get(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=categories`);
    const json = await response.json();
    const entry = json && json[appId];

    if (!entry || !entry.success) {
        return null;
    }

    return (entry.data.categories || []).some(category => category.id === IAP_CATEGORY_ID);
}

test('home page: script runs and the takeover matches its game', async ({ page, request }, testInfo) => {

    const log = CollectScriptLog(page);
    const errors = TrackErrors(page);

    await page.goto('https://store.steampowered.com/', { waitUntil: 'load' });
    await InjectUserscript(page, { script: SCRIPT, values: { mode: 'hide' } });

    await expect.poll(() => log.some(line => line.includes('Started'))).toBe(true);

    const takeoverLink = page.locator('.home_page_takeover_sizer[data-ds-appid]');

    if (await takeoverLink.count() > 0) {

        const appId = await takeoverLink.first().getAttribute('data-ds-appid');
        const hasIap = await HasIap(request, appId);

        testInfo.annotations.push({ type: 'takeover', description: `app ${appId}, IAP: ${hasIap}` });

        if (hasIap) {
            await expect(page.locator('html')).toHaveClass(/tm-steam-iap-takeover-hidden/, { timeout: 15000 });
            await expect(page.locator('.static_takeover_ctn')).toHaveCSS('display', 'none');
        }
        else {
            await page.waitForTimeout(3000);
            await expect(page.locator('html')).not.toHaveClass(/tm-steam-iap-takeover/);
        }

        // Never hidden as a tile on its own (regression 1.1.3)
        await expect(takeoverLink.first()).not.toHaveClass(/tm-steam-iap-hidden/);
    }
    else {
        testInfo.annotations.push({ type: 'takeover', description: 'no takeover on the page right now' });
    }

    // Let a few lookups finish before taking the screenshot
    await page.waitForTimeout(5000);

    const hiddenCount = await page.locator('.tm-steam-iap-hidden').count();
    testInfo.annotations.push({ type: 'hidden tiles', description: String(hiddenCount) });

    await page.screenshot({ path: testInfo.outputPath('home.png'), fullPage: false });

    expect(log.filter(line => line.startsWith('error'))).toEqual([]);
    expect(errors.filter(error => error.startsWith('pageerror') && error.includes('HideIAP'))).toEqual([]);
});

test('app page: Warframe shows the in-game purchases banner', async ({ page }, testInfo) => {

    // Skip the age gate
    await page.context().addCookies([
        { name: 'birthtime', value: '470703601', domain: 'store.steampowered.com', path: '/' },
        { name: 'wants_mature_content', value: '1', domain: 'store.steampowered.com', path: '/' },
    ]);

    await page.goto('https://store.steampowered.com/app/230410/Warframe/', { waitUntil: 'load' });
    await InjectUserscript(page, { script: SCRIPT, values: { mode: 'hide' } });

    await expect(page.locator('.tm-steam-iap-banner')).toHaveCount(1);
    await expect(page.locator('.tm-steam-iap-banner')).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath('app-warframe.png'), fullPage: false });
});
