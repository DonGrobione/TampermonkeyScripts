// Offline tests for YouTube/HighestQuality.user.js against a stand-in watch
// page with a fake player API (see tests/fixtures/youtube/watch.html)

const { test, expect } = require('@playwright/test');
const { InjectUserscript, MockSite, TrackErrors } = require('../helpers/userscript');

const SCRIPT = 'YouTube/HighestQuality.user.js';

const ORIGIN = 'https://www.youtube.com';

// player: config for CreateFakePlayer(), or null to start without a player API
async function OpenWatchPage(page, { player = {} } = {}) {

    await MockSite(page, {
        origin: ORIGIN,
        fixturesDir: 'youtube',
        pages: { '/watch': 'watch.html' },
    });

    const errors = TrackErrors(page);

    await page.goto(ORIGIN + '/watch?v=video1', { waitUntil: 'load' });

    if (player) {
        await page.evaluate(config => window.CreateFakePlayer(config), player);
    }

    await InjectUserscript(page, { script: SCRIPT });

    return { errors };
}

function Calls(page) {
    return page.evaluate(() => window.__ytCalls);
}

test('selects the highest quality level', async ({ page }) => {

    const { errors } = await OpenWatchPage(page);

    await expect.poll(() => Calls(page)).toEqual([
        ['setPlaybackQualityRange', 'hd1080', 'hd1080'],
        ['setPlaybackQuality', 'hd1080'],
    ]);
    expect(errors).toEqual([]);
});

test('ranks the levels itself when the player returns them unsorted', async ({ page }) => {

    await OpenWatchPage(page, { player: { levels: ['medium', 'auto', 'hd1080', 'tiny', 'hd2160', 'hd720'] } });

    await expect.poll(() => Calls(page)).toContainEqual(['setPlaybackQuality', 'hd2160']);
});

test('picks the Premium bitrate when it is playable', async ({ page }) => {

    await OpenWatchPage(page, {
        player: {
            qualityData: [
                { quality: 'hd1080', qualityLabel: '1080p Premium', isPlayable: true, formatId: '356' },
                { quality: 'hd1080', qualityLabel: '1080p', isPlayable: true, formatId: '137' },
                { quality: 'hd720', qualityLabel: '720p', isPlayable: true, formatId: '136' },
            ],
        },
    });

    await expect.poll(() => Calls(page)).toEqual([
        ['setPlaybackQualityRange', 'hd1080', 'hd1080', '356'],
    ]);
});

test('ignores a Premium bitrate that is not playable', async ({ page }) => {

    await OpenWatchPage(page, {
        player: {
            qualityData: [
                { quality: 'hd1080', qualityLabel: '1080p Premium', isPlayable: false, formatId: '356' },
                { quality: 'hd1080', qualityLabel: '1080p', isPlayable: true, formatId: '137' },
            ],
        },
    });

    await expect.poll(() => Calls(page)).toEqual([
        ['setPlaybackQualityRange', 'hd1080', 'hd1080'],
        ['setPlaybackQuality', 'hd1080'],
    ]);
});

test('waits for an ad to end', async ({ page }) => {

    await OpenWatchPage(page, { player: { ad: true, levels: ['large', 'medium', 'auto'] } });

    await page.waitForTimeout(1000);
    expect(await Calls(page)).toEqual([]);

    // The ad ends and the video starts playing
    await page.evaluate(() => {
        window.__ytPlayer.load({ levels: ['hd1440', 'hd1080', 'hd720', 'auto'] });
        window.__ytPlayer.setAd(false);
        window.__ytPlayer.fireStateChange(1);
    });

    await expect.poll(() => Calls(page)).toContainEqual(['setPlaybackQuality', 'hd1440']);
});

test('applies again after navigating to another video', async ({ page }) => {

    await OpenWatchPage(page);
    await expect.poll(() => Calls(page)).toContainEqual(['setPlaybackQuality', 'hd1080']);

    await page.evaluate(() => {
        window.__ytPlayer.load({ videoId: 'video2', levels: ['hd720', 'large', 'auto'], quality: 'auto' });
        document.dispatchEvent(new Event('yt-navigate-finish'));
    });

    await expect.poll(() => Calls(page)).toContainEqual(['setPlaybackQuality', 'hd720']);

    // The player was hooked once, not again on navigation
    expect(await page.evaluate(() => window.__ytPlayer.listenerCount())).toBe(1);
});

test('applies again when the next playlist video is cued', async ({ page }) => {

    await OpenWatchPage(page);
    await expect.poll(() => Calls(page)).toHaveLength(2);

    // Wait until the retry loop is over, so only the state change can apply
    await page.waitForTimeout(500);

    await page.evaluate(() => {
        window.__ytPlayer.load({ videoId: 'video3', levels: ['hd2160', 'hd1080', 'auto'], quality: 'hd1080' });
        window.__ytPlayer.fireStateChange(5);
    });

    await expect.poll(() => Calls(page)).toContainEqual(['setPlaybackQuality', 'hd2160']);
});

test('does nothing more while the chosen quality is still active', async ({ page }) => {

    await OpenWatchPage(page);
    await expect.poll(() => Calls(page)).toHaveLength(2);

    await page.evaluate(() => window.__ytPlayer.fireStateChange(1));
    await page.waitForTimeout(500);

    expect(await Calls(page)).toHaveLength(2);
});

test('picks up a player that loads late', async ({ page }) => {

    await OpenWatchPage(page, { player: null });

    await page.waitForTimeout(1000);
    await page.evaluate(() => window.CreateFakePlayer({ levels: ['hd720', 'large', 'auto'] }));

    await expect.poll(() => Calls(page)).toContainEqual(['setPlaybackQuality', 'hd720']);
});

test('leaves the quality alone when only unknown levels are offered', async ({ page }) => {

    const { errors } = await OpenWatchPage(page, { player: { levels: ['auto'] } });

    await page.waitForTimeout(1500);

    expect(await Calls(page)).toEqual([]);
    expect(errors).toEqual([]);
});
