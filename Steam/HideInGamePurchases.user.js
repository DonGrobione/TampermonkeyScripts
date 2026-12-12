// ==UserScript==
// @name         Steam Hide In-Game Purchases
// @namespace    local.steam.hideingamepurchases
// @version      1.3.0
// @author       DonGrobione
// @license      AGPL-3.0-only
// @homepageURL  https://github.com/DonGrobione/TampermonkeyScripts
// @supportURL   https://github.com/DonGrobione/TampermonkeyScripts/issues
// @description  Hides (or dims) games with in-game purchases on the Steam store, warns on their store pages and can add them to your Steam ignore list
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
    const AUTO_IGNORE_KEY = 'autoIgnore';
    const AUTO_IGNORED_KEY = 'autoIgnored';

    // 'hide' removes matching games from view, 'dim' only fades and tags them
    const MODES = ['hide', 'dim'];

    const HIDDEN_CLASS = 'tm-steam-iap-hidden';
    const DIMMED_CLASS = 'tm-steam-iap-dimmed';
    const CHECKED_ATTRIBUTE = 'data-tm-iap-checked';
    const CARD_ATTRIBUTE = 'data-tm-iap-card';

    // Pages rendered by Steam's newer React front end. Their tiles carry no
    // data-ds-appid, so games are found through their /app/<id> links instead
    const LINK_SCAN_PATHS = /^\/(category|sale|tags|developer|publisher|franchise|curator)\//;
    const APP_LINK_SELECTOR = 'a[href*="/app/"]';
    const APP_LINK_PATTERN = /^\/app\/(\d+)/;

    // How far up from a link the script may walk to find the game's card.
    // If no boundary to a neighbouring game is found within this depth,
    // nothing is hidden (safer than hiding a whole section)
    const MAX_CARD_DEPTH = 10;

    let mode = GM_getValue(MODE_KEY, 'hide');
    if (!MODES.includes(mode)) {
        mode = 'hide';
    }

    // Opt-in: adds detected games to the Steam account's ignore list
    let autoIgnore = GM_getValue(AUTO_IGNORE_KEY, false) === true;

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
    // Auto-ignore (Steam account ignore list)
    // ---------------------------------------------------------------------

    // { [appId]: timestamp } of games this script already ignored. Kept
    // forever, so every game is sent to Steam only once
    const autoIgnored = GM_getValue(AUTO_IGNORED_KEY, {});
    let autoIgnoredSaveTimer = null;

    const ignoreQueue = [];
    const ignoreQueued = new Set();
    let ignoreQueueRunning = false;

    // Loaded once per page: { owned, wishlist, ignored } sets, or null if
    // the user is not logged in
    let userDataPromise = null;
    let loggedOutNotified = false;

    function MaybeAutoIgnore(appId) {

        if (!autoIgnore || autoIgnored[appId] || ignoreQueued.has(appId)) {
            return;
        }

        ignoreQueued.add(appId);
        ignoreQueue.push(appId);
        RunIgnoreQueue();
    }

    function RecordAutoIgnored(appId) {

        autoIgnored[appId] = Date.now();

        clearTimeout(autoIgnoredSaveTimer);
        autoIgnoredSaveTimer = setTimeout(() => GM_setValue(AUTO_IGNORED_KEY, autoIgnored), 2000);
    }

    function GetSessionId() {

        const match = document.cookie.match(/(?:^|;\s*)sessionid=([^;]+)/);

        return match ? decodeURIComponent(match[1]) : null;
    }

    function LoadUserData() {

        if (!userDataPromise) {
            userDataPromise = FetchUserData().catch(error => {
                console.error(`${LOG_PREFIX} Could not load Steam user data, auto-ignore is paused:`, error);
                return null;
            });
        }

        return userDataPromise;
    }

    async function FetchUserData() {

        const response = await fetch('/dynamicstore/userdata/', { credentials: 'same-origin' });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const json = await response.json();

        // Logged-out users get an empty object without these lists
        if (!json || !Array.isArray(json.rgOwnedApps)) {
            return null;
        }

        const ToSet = list => new Set((list || []).map(String));

        return {
            owned: ToSet(json.rgOwnedApps),
            wishlist: ToSet(json.rgWishlist),
            // rgIgnoredApps is an object { [appId]: reason }
            ignored: new Set(Object.keys(json.rgIgnoredApps || {})),
        };
    }

    async function RunIgnoreQueue() {

        if (ignoreQueueRunning) {
            return;
        }

        ignoreQueueRunning = true;

        const sessionId = GetSessionId();
        const userData = sessionId ? await LoadUserData() : null;

        if (!userData) {
            if (!loggedOutNotified) {
                loggedOutNotified = true;
                console.log(`${LOG_PREFIX} Not logged in, auto-ignore skipped`);
            }
            ignoreQueue.length = 0;
            ignoreQueueRunning = false;
            return;
        }

        while (ignoreQueue.length > 0) {

            const appId = ignoreQueue[0];

            if (userData.owned.has(appId) || userData.wishlist.has(appId)) {
                ignoreQueue.shift();
                continue;
            }

            if (userData.ignored.has(appId)) {
                RecordAutoIgnored(appId);
                ignoreQueue.shift();
                continue;
            }

            try {
                await PostIgnore(sessionId, appId);
                userData.ignored.add(appId);
                RecordAutoIgnored(appId);
                console.log(`${LOG_PREFIX} Auto-ignored app ${appId}`);
            }
            catch (error) {
                if (error.rateLimited) {
                    console.warn(`${LOG_PREFIX} Ignore rate limited, pausing for ${RATE_LIMIT_BACKOFF_MILLISECONDS / 1000}s`);
                    await Wait(RATE_LIMIT_BACKOFF_MILLISECONDS);
                    continue;
                }

                console.error(`${LOG_PREFIX} Could not ignore app ${appId}:`, error);
            }

            ignoreQueue.shift();
            await Wait(REQUEST_DELAY_MILLISECONDS);
        }

        ignoreQueueRunning = false;
    }

    async function PostIgnore(sessionId, appId) {

        const response = await fetch('/recommended/ignorerecommendation/', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: new URLSearchParams({ sessionid: sessionId, appid: appId, remove: '0' }),
        });

        if (response.status === 429) {
            const error = new Error('Rate limited');
            error.rateLimited = true;
            throw error;
        }

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
    }

    // ---------------------------------------------------------------------
    // Store listings
    // ---------------------------------------------------------------------

    // Every classic Steam store tile (search results, home page carousels,
    // tabs, recommendation lists, ...) carries a data-ds-appid attribute
    const ITEM_SELECTOR = `[data-ds-appid]:not([${CHECKED_ATTRIBUTE}])`;

    // Elements that carry a data-ds-appid but are page layout, not game tiles.
    // The home page takeover ad is an invisible link that reserves the
    // banner's height, hiding it alone collapses the banner area. The
    // takeover is handled as a whole by CheckTakeover instead
    const IGNORED_ITEM_SELECTOR = '.home_page_takeover_link, .home_page_takeover_sizer';

    const intersectionObserver = new IntersectionObserver(entries => {

        for (const entry of entries) {
            if (entry.isIntersecting) {
                intersectionObserver.unobserve(entry.target);

                if (entry.target.hasAttribute('data-ds-appid')) {
                    CheckItem(entry.target);
                }
                else {
                    CheckLink(entry.target);
                }
            }
        }

    }, { rootMargin: '1500px 0px' });

    function ScanPage() {

        ScanTiles();

        if (LINK_SCAN_PATHS.test(location.pathname)) {
            ValidateCards();
            ScanLinks();
        }
    }

    function ScanTiles() {

        for (const item of document.querySelectorAll(ITEM_SELECTOR)) {

            item.setAttribute(CHECKED_ATTRIBUTE, '');

            if (item.closest(IGNORED_ITEM_SELECTOR)) {
                continue;
            }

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
                ApplyResult(item, appId, cached);
                continue;
            }

            intersectionObserver.observe(item);
        }
    }

    async function CheckItem(item) {

        const appId = item.getAttribute('data-ds-appid');
        const hasIap = await LookupApp(appId);

        ApplyResult(item, appId, hasIap);
    }

    function ApplyResult(item, appId, hasIap) {

        if (hasIap !== true) {
            return;
        }

        MaybeAutoIgnore(appId);

        item.classList.add(mode === 'hide' ? HIDDEN_CLASS : DIMMED_CLASS);
    }

    // ---------------------------------------------------------------------
    // React store pages (category, sale, tag, developer, ... pages)
    // ---------------------------------------------------------------------

    // Returns the app id a link points to, or null for anything that is not
    // a store app link (e.g. community or external links)
    function GetLinkAppId(link) {

        let url;
        try {
            url = new URL(link.href, location.href);
        }
        catch {
            return null;
        }

        if (url.hostname !== location.hostname) {
            return null;
        }

        const match = url.pathname.match(APP_LINK_PATTERN);

        return match ? match[1] : null;
    }

    // All app ids linked within an element (including the element itself)
    function GetAppIdsWithin(element) {

        const appIds = new Set();
        const links = [...element.querySelectorAll(APP_LINK_SELECTOR)];

        if (element.matches(APP_LINK_SELECTOR)) {
            links.push(element);
        }

        for (const link of links) {
            const appId = GetLinkAppId(link);
            if (appId) {
                appIds.add(appId);
            }
        }

        return appIds;
    }

    // The card is the outermost ancestor that only links to this one game.
    // Its parent is the first element that also contains other games
    function FindCard(link, appId) {

        let card = link;

        for (let depth = 0; depth < MAX_CARD_DEPTH; depth++) {

            const parent = card.parentElement;
            if (!parent || parent === document.body) {
                return null;
            }

            const appIds = GetAppIdsWithin(parent);
            if (appIds.size !== 1 || !appIds.has(appId)) {
                return card;
            }

            card = parent;
        }

        return null;
    }

    function ScanLinks() {

        for (const link of document.querySelectorAll(APP_LINK_SELECTOR)) {

            // Classic tiles are handled by ScanTiles
            if (link.closest('[data-ds-appid]')) {
                continue;
            }

            const appId = GetLinkAppId(link);
            if (!appId) {
                continue;
            }

            // The attribute stores the app id, so a link that React reuses
            // for a different game gets checked again
            if (link.getAttribute(CHECKED_ATTRIBUTE) === appId) {
                continue;
            }

            link.setAttribute(CHECKED_ATTRIBUTE, appId);

            const cached = GetCachedResult(appId);
            if (cached !== undefined) {
                ApplyLinkResult(link, appId, cached);
                continue;
            }

            intersectionObserver.observe(link);
        }
    }

    async function CheckLink(link) {

        const appId = GetLinkAppId(link);
        if (!appId) {
            return;
        }

        const hasIap = await LookupApp(appId);

        ApplyLinkResult(link, appId, hasIap);
    }

    function ApplyLinkResult(link, appId, hasIap) {

        if (hasIap !== true) {
            return;
        }

        MaybeAutoIgnore(appId);

        // The link may have been re-rendered for another game meanwhile
        if (!link.isConnected || GetLinkAppId(link) !== appId) {
            return;
        }

        const card = FindCard(link, appId);
        if (!card) {
            return;
        }

        card.classList.add(mode === 'hide' ? HIDDEN_CLASS : DIMMED_CLASS);
        card.setAttribute(CARD_ATTRIBUTE, appId);
    }

    // React may reuse a hidden card's element for a different game,
    // so cards that no longer show their game are restored
    function ValidateCards() {

        for (const card of document.querySelectorAll(`[${CARD_ATTRIBUTE}]`)) {

            if (!GetAppIdsWithin(card).has(card.getAttribute(CARD_ATTRIBUTE))) {
                card.classList.remove(HIDDEN_CLASS, DIMMED_CLASS);
                card.removeAttribute(CARD_ATTRIBUTE);
            }
        }
    }

    function ReapplyMode() {

        const oldClass = mode === 'hide' ? DIMMED_CLASS : HIDDEN_CLASS;
        const newClass = mode === 'hide' ? HIDDEN_CLASS : DIMMED_CLASS;

        for (const item of document.querySelectorAll(`.${oldClass}`)) {
            item.classList.replace(oldClass, newClass);
        }

        if (takeoverHasIap) {
            ApplyTakeoverResult(true);
        }
    }

    // ---------------------------------------------------------------------
    // Home page takeover ad
    // ---------------------------------------------------------------------

    // The takeover is spread over several elements (menu background,
    // gradient overlay, video, static background and an invisible link
    // that reserves its height). They are switched together through a
    // class on the root element
    const TAKEOVER_LINK_SELECTOR = '.home_page_takeover_sizer[data-ds-appid]';
    const TAKEOVER_PARTS_SELECTOR = [
        '.menu_takeover_background',
        '.store_bg_overlay',
        '#takeover_videos',
        '.static_takeover_ctn',
        '.home_page_takeover_link',
    ].join(', ');
    const TAKEOVER_HIDDEN_CLASS = 'tm-steam-iap-takeover-hidden';
    const TAKEOVER_DIMMED_CLASS = 'tm-steam-iap-takeover-dimmed';

    let takeoverHasIap = false;

    async function CheckTakeover() {

        const link = document.querySelector(TAKEOVER_LINK_SELECTOR);
        if (!link) {
            return;
        }

        const appId = link.getAttribute('data-ds-appid');
        if (!/^\d+$/.test(appId)) {
            return;
        }

        takeoverHasIap = await LookupApp(appId) === true;

        if (takeoverHasIap) {
            MaybeAutoIgnore(appId);
        }

        ApplyTakeoverResult(takeoverHasIap);
    }

    function ApplyTakeoverResult(hasIap) {

        const root = document.documentElement;

        root.classList.toggle(TAKEOVER_HIDDEN_CLASS, hasIap && mode === 'hide');
        root.classList.toggle(TAKEOVER_DIMMED_CLASS, hasIap && mode === 'dim');

        // A hidden video would otherwise keep decoding in the background
        const video = document.getElementById('home_video_desktop');
        if (video && hasIap && mode === 'hide') {
            video.pause();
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
        MaybeAutoIgnore(match[1]);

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
            .${TAKEOVER_HIDDEN_CLASS} :is(${TAKEOVER_PARTS_SELECTOR}) {
                display: none !important;
            }
            .${TAKEOVER_DIMMED_CLASS} :is(${TAKEOVER_PARTS_SELECTOR}) {
                opacity: 0.25 !important;
                filter: grayscale(1);
            }
            .apphub_HeaderStandardTop:has(.tm-steam-iap-banner) .apphub_OtherSiteInfo {
                margin-inline-start: 12px;
            }
            .tm-steam-iap-banner {
                /* New formatting context: shrinks beside the floated Community Hub button */
                display: flow-root;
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

        GM_registerMenuCommand(
            `Auto-ignore on Steam: ${autoIgnore ? 'On' : 'Off'} (click to toggle)`,
            () => {
                if (!autoIgnore && !confirm(
                    'Steam Hide In-Game Purchases: turn on auto-ignore?\n\n'
                    + 'Every game found with in-game purchases is added to your Steam account\'s ignore list '
                    + '(games you own or wishlisted are skipped). You can undo this per game on Steam.'
                )) {
                    return;
                }

                autoIgnore = !autoIgnore;
                GM_setValue(AUTO_IGNORE_KEY, autoIgnore);
                console.log(`${LOG_PREFIX} Auto-ignore switched ${autoIgnore ? 'on' : 'off'}`);
                alert(`Steam Hide In-Game Purchases: auto-ignore is now ${autoIgnore ? 'on' : 'off'}.\nReload the page to apply it and update this menu label.`);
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

    console.log(`${LOG_PREFIX} Started (mode: ${mode}, auto-ignore: ${autoIgnore ? 'on' : 'off'})`);

    PruneCache();
    InjectStyles();
    RegisterMenu();
    MarkAppPage();
    CheckTakeover();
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
