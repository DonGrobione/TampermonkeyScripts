// Steam store mock for Steam/HideInGamePurchases.user.js

const { MockSite } = require('./userscript');

const IAP_CATEGORY_ID = 35;

// Serves fixture pages from tests/fixtures/steam for store.steampowered.com
// and answers the appdetails API. iapAppIds lists the apps that report
// category 35. Returns the list of requested app ids
async function MockSteam(page, { pages, iapAppIds = [] }) {

    const requestedAppIds = [];

    await MockSite(page, {
        origin: 'https://store.steampowered.com',
        fixturesDir: 'steam',
        pages,
        handle: (route, url) => {

            if (url.pathname !== '/api/appdetails') {
                return undefined;
            }

            const appId = url.searchParams.get('appids');
            requestedAppIds.push(appId);

            const categories = iapAppIds.includes(appId)
                ? [{ id: 2, description: 'Single-player' }, { id: IAP_CATEGORY_ID, description: 'In-App Purchases' }]
                : [{ id: 2, description: 'Single-player' }];

            return route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({ [appId]: { success: true, data: { categories } } }),
            });
        },
    });

    return requestedAppIds;
}

module.exports = { MockSteam };
