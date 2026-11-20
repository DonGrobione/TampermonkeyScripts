// ==UserScript==
// @name         Steam Hide In-Game Purchases
// @namespace    local.steam.hideingamepurchases
// @version      1.0.0
// @description  Hides (or dims) games with in-game purchases on the Steam store and warns on their store pages
// @match        https://store.steampowered.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @updateURL    https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/Steam/HideInGamePurchases.user.js
// @downloadURL  https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/Steam/HideInGamePurchases.user.js
// ==/UserScript==

(function () {
    'use strict';

    const LOG_PREFIX = '[Steam HideIAP]';

    // Steam category id for "In-App Purchases" (language independent)
    const IAP_CATEGORY_ID = 35;

    // How long a lookup result stays valid (days)
    const CACHE_TTL_DAYS = 7;
    const CACHE_TTL_MILLISECONDS = CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;

    // Steam rate-limits the appdetails API (~200 requests / 5 minutes),
    // so lookups are queued and spaced out
    const REQUEST_DELAY_MILLISECONDS = 350;
    const RATE_LIMIT_BACKOFF_MILLISECONDS = 60 * 1000;

    const CACHE_KEY = 'iapCache';
    const MODE_KEY = 'mode';

    // 'hide' removes matching games from view, 'dim' only fades and tags them
    const MODES = ['hide', 'dim'];

    const HIDDEN_CLASS = 'tm-steam-iap-hidden';
    const DIMMED_CLASS = 'tm-steam-iap-dimmed';
    const CHECKED_ATTRIBUTE = 'data-tm-iap-checked';

    let mode = GM_getValue(MODE_KEY, 'hide');
    if (!MODES.includes(mode)) {
        mode = 'hide';
    }

    // ---------------------------------------------------------------------
    // Cache
    // ---------------------------------------------------------------------

    // { [appId]: { iap: boolean, t: timestamp } }
    const cache = GM_getValue(CACHE_KEY, {});
    let cacheSaveTimer = null;

    function GetCachedResult(appId) {

        const entry = cache[appId];

        if (!entry || Date.now() - entry.t > CACHE_TTL_MILLISECONDS) {
            return undefined;
        }

        return entry.iap;
    }

    function SetCachedResult(appId, hasIap) {

        cache[appId] = { iap: hasIap, t: Date.now() };

        // Batch writes, GM_setValue on every result would be wasteful
        clearTimeout(cacheSaveTimer);
        cacheSaveTimer = setTimeout(() => GM_setValue(CACHE_KEY, cache), 2000);
    }

    function PruneCache() {

        const now = Date.now();
        let removed = 0;

        for (const appId of Object.keys(cache)) {
            if (now - cache[appId].t > CACHE_TTL_MILLISECONDS) {
                delete cache[appId];
                removed++;
            }
        }

        if (removed > 0) {
            GM_setValue(CACHE_KEY, cache);
        }
    }

    // ---------------------------------------------------------------------
    // Lookup queue
    // ---------------------------------------------------------------------

    const pendingLookups = new Map(); // appId -> Promise<boolean|null>
    const queue = [];
    let queueRunning = false;

    function LookupApp(appId) {

        const cached = GetCachedResult(appId);
        if (cached !== undefined) {
            return Promise.resolve(cached);
        }

        if (pendingLookups.has(appId)) {
            return pendingLookups.get(appId);
        }

        const promise = new Promise(resolve => {
            queue.push({ appId, resolve });
        });

        pendingLookups.set(appId, promise);
        RunQueue();

        return promise;
    }

    async function RunQueue() {

        if (queueRunning) {
            return;
        }

        queueRunning = true;

        while (queue.length > 0) {

            const { appId, resolve } = queue.shift();

            try {
                const result = await FetchIapStatus(appId);
                if (result !== null) {
                    SetCachedResult(appId, result);
                }
                resolve(result);
            }
            catch (error) {
                if (error.rateLimited) {
                    console.warn(`${LOG_PREFIX} Rate limited, pausing for ${RATE_LIMIT_BACKOFF_MILLISECONDS / 1000}s`);
                    queue.unshift({ appId, resolve });
                    await Wait(RATE_LIMIT_BACKOFF_MILLISECONDS);
                    continue;
                }

                console.error(`${LOG_PREFIX} Lookup failed for app ${appId}:`, error);
                resolve(null);
            }

            pendingLookups.delete(appId);
            await Wait(REQUEST_DELAY_MILLISECONDS);
        }

        queueRunning = false;
    }

    // Returns true/false, or null if Steam has no data for the app
    async function FetchIapStatus(appId) {

        const response = await fetch(
            `/api/appdetails?appids=${appId}&filters=categories`,
            { credentials: 'same-origin' }
        );

        if (response.status === 429 || response.status === 403) {
            const error = new Error('Rate limited');
            error.rateLimited = true;
            throw error;
        }

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const json = await response.json();

        // Steam returns null when rate limiting on some edges
        if (json === null) {
            const error = new Error('Rate limited (null response)');
            error.rateLimited = true;
            throw error;
        }

        const entry = json[appId];

        if (!entry || !entry.success) {
            return null;
        }

        const categories = (entry.data && entry.data.categories) || [];

        return categories.some(category => category.id === IAP_CATEGORY_ID);
    }

    function Wait(milliseconds) {
        return new Promise(resolve => setTimeout(resolve, milliseconds));
    }

    // ---------------------------------------------------------------------
    // Store listings
    // ---------------------------------------------------------------------

    // Every classic Steam store tile (search results, home page carousels,
    // tabs, recommendation lists, ...) carries a data-ds-appid attribute
    const ITEM_SELECTOR = `[data-ds-appid]:not([${CHECKED_ATTRIBUTE}])`;

    const intersectionObserver = new IntersectionObserver(entries => {

        for (const entry of entries) {
            if (entry.isIntersecting) {
                intersectionObserver.unobserve(entry.target);
                CheckItem(entry.target);
            }
        }

    }, { rootMargin: '1500px 0px' });

    function ScanPage() {

        for (const item of document.querySelectorAll(ITEM_SELECTOR)) {

            item.setAttribute(CHECKED_ATTRIBUTE, '');

            // Skip nested tiles, the outermost one is the visible card
            if (item.parentElement && item.parentElement.closest('[data-ds-appid]')) {
                continue;
            }

            // Bundles/packages list several app ids, they are left alone
            const appId = item.getAttribute('data-ds-appid');
            if (!/^\d+$/.test(appId)) {
                continue;
            }

            // Cached results are applied right away to avoid flicker
            const cached = GetCachedResult(appId);
            if (cached !== undefined) {
                ApplyResult(item, cached);
                continue;
            }

            intersectionObserver.observe(item);
        }
    }

    async function CheckItem(item) {

        const appId = item.getAttribute('data-ds-appid');
        const hasIap = await LookupApp(appId);

        ApplyResult(item, hasIap);
    }

    function ApplyResult(item, hasIap) {

        if (hasIap !== true) {
            return;
        }

        item.classList.add(mode === 'hide' ? HIDDEN_CLASS : DIMMED_CLASS);
    }

    function ReapplyMode() {

        const oldClass = mode === 'hide' ? DIMMED_CLASS : HIDDEN_CLASS;
        const newClass = mode === 'hide' ? HIDDEN_CLASS : DIMMED_CLASS;

        for (const item of document.querySelectorAll(`.${oldClass}`)) {
            item.classList.replace(oldClass, newClass);
        }
    }

    // ---------------------------------------------------------------------
    // App detail page
    // ---------------------------------------------------------------------

    function MarkAppPage() {

        const match = location.pathname.match(/^\/app\/(\d+)/);
        if (!match) {
            return;
        }

        // The features list on the page links to the category directly
        const iapLink = document.querySelector(
            `.game_area_features_list_ctn a[href*="category2=${IAP_CATEGORY_ID}"]`
        );

        if (!iapLink) {
            SetCachedResult(match[1], false);
            return;
        }

        SetCachedResult(match[1], true);

        const target = document.querySelector('.apphub_AppName')
            || document.querySelector('.page_title_area');

        if (!target || document.querySelector('.tm-steam-iap-banner')) {
            return;
        }

        const banner = document.createElement('div');
        banner.className = 'tm-steam-iap-banner';
        banner.textContent = '⚠ This game contains in-game purchases';

        target.insertAdjacentElement('afterend', banner);
    }

    // ---------------------------------------------------------------------
    // Styles
    // ---------------------------------------------------------------------

    function InjectStyles() {

        const style = document.createElement('style');
        style.textContent = `
            .${HIDDEN_CLASS} {
                display: none !important;
            }
            .${DIMMED_CLASS} {
                opacity: 0.25 !important;
                filter: grayscale(1);
                position: relative;
            }
            .${DIMMED_CLASS}:hover {
                opacity: 0.8 !important;
            }
            .${DIMMED_CLASS}::after {
                content: 'In-game purchases';
                position: absolute;
                top: 4px;
                right: 4px;
                padding: 2px 6px;
                background: #a33;
                color: #fff;
                font-size: 11px;
                border-radius: 2px;
                pointer-events: none;
                z-index: 5;
            }
            .tm-steam-iap-banner {
                margin: 8px 0;
                padding: 8px 12px;
                background: #a33;
                color: #fff;
                font-size: 14px;
                border-radius: 2px;
            }
        `;

        document.head.appendChild(style);
    }

    // ---------------------------------------------------------------------
    // Menu
    // ---------------------------------------------------------------------

    function RegisterMenu() {

        GM_registerMenuCommand(
            `Mode: ${mode === 'hide' ? 'Hide' : 'Dim'} (click to switch)`,
            () => {
                mode = mode === 'hide' ? 'dim' : 'hide';
                GM_setValue(MODE_KEY, mode);
                ReapplyMode();
                console.log(`${LOG_PREFIX} Mode switched to "${mode}"`);
                alert(`Steam Hide In-Game Purchases: mode is now "${mode}".\nReload the page to update this menu label.`);
            }
        );

        GM_registerMenuCommand('Clear lookup cache', () => {
            for (const appId of Object.keys(cache)) {
                delete cache[appId];
            }
            GM_deleteValue(CACHE_KEY);
            alert('Steam Hide In-Game Purchases: cache cleared. Reload the page to re-check all games.');
        });
    }

    // ---------------------------------------------------------------------
    // Start
    // ---------------------------------------------------------------------

    console.log(`${LOG_PREFIX} Started (mode: ${mode})`);

    PruneCache();
    InjectStyles();
    RegisterMenu();
    MarkAppPage();
    ScanPage();

    // Steam loads more results dynamically (infinite scroll, carousels)
    let scanScheduled = false;

    const mutationObserver = new MutationObserver(() => {

        if (scanScheduled) {
            return;
        }

        scanScheduled = true;

        requestAnimationFrame(() => {
            scanScheduled = false;
            ScanPage();
        });
    });

    mutationObserver.observe(document.body, { childList: true, subtree: true });

})();
