// ==UserScript==
// @name         MangaDex Update Filter
// @namespace    local.mangadex.updatefilter
// @version      1.2.4
// @author       DonGrobione
// @license      AGPL-3.0-only
// @homepageURL  https://github.com/DonGrobione/TampermonkeyScripts
// @supportURL   https://github.com/DonGrobione/TampermonkeyScripts/issues
// @description  Filters the MangaDex latest updates list: hides or dims titles you dropped or are already reading, each with its own toggle in the Tampermonkey menu
// @match        https://mangadex.org/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api.mangadex.org
// @run-at       document-idle
// @updateURL    https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/MangaDex/UpdateFilter.user.js
// @downloadURL  https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/MangaDex/UpdateFilter.user.js
// ==/UserScript==

(function () {
    'use strict';

    const LOG_PREFIX = '[MangaDex UpdateFilter]';

    const API_URL = 'https://api.mangadex.org/manga/status';

    // The title lists are reloaded when they are older than this
    const REFRESH_MILLISECONDS = 60 * 60 * 1000;

    // Filtered reading statuses. Each one has its own mode:
    // 'hide' removes the titles from view, 'dim' only fades and tags them
    // listKey stores { ids: [mangaId, ...], t: timestamp }
    const FILTERS = [
        { status: 'dropped', label: 'Dropped', menuLabel: 'Dropped Titles', listKey: 'dropped', modeKey: 'droppedMode' },
        { status: 'reading', label: 'Reading', menuLabel: 'Reading Titles', listKey: 'reading', modeKey: 'readingMode' },
    ];

    const MODE_LABELS = { hide: 'Hide', dim: 'Dim' };

    // Pages the script works on (MangaDex is a single page app, so the
    // script runs everywhere and checks the path on every scan)
    const ACTIVE_PATHS = /^\/titles\/latest\/?$/;

    const HIDDEN_CLASS = 'tm-mangadex-filtered-hidden';
    const DIMMED_CLASS = 'tm-mangadex-filtered-dimmed';
    const CARD_ATTRIBUTE = 'data-tm-filtered-card';
    const LABEL_ATTRIBUTE = 'data-tm-filtered-label';

    const TITLE_LINK_SELECTOR = 'a[href*="/title/"]';
    const TITLE_LINK_PATTERN = /^\/title\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

    // How far up from a title link the script may walk to find the entry.
    // If no boundary to a neighbouring title is found within this depth,
    // nothing is hidden (safer than hiding the whole list)
    const MAX_CARD_DEPTH = 12;

    for (const filter of FILTERS) {

        const mode = GM_getValue(filter.modeKey, 'hide');
        filter.mode = mode in MODE_LABELS ? mode : 'hide';

        const stored = GM_getValue(filter.listKey, null);
        filter.ids = new Set(stored && Array.isArray(stored.ids) ? stored.ids : []);
        filter.loadedAt = stored && stored.t ? stored.t : 0;
    }

    // e.g. "12 dropped, 34 reading"
    function DescribeLists() {
        return FILTERS.map(filter => `${filter.ids.size} ${filter.status}`).join(', ');
    }

    // The filter that applies to a title, or null if it has none
    function GetFilter(mangaId) {
        return FILTERS.find(filter => filter.ids.has(mangaId)) || null;
    }

    // ---------------------------------------------------------------------
    // Title lists
    // ---------------------------------------------------------------------

    // MangaDex keeps the login (OpenID Connect) in the browser storage.
    // The exact key is not documented, so every stored JSON value is searched
    // for a non-expired access_token
    function GetAccessToken() {

        for (const storage of [localStorage, sessionStorage]) {
            for (let index = 0; index < storage.length; index++) {

                let value;
                try {
                    value = JSON.parse(storage.getItem(storage.key(index)));
                }
                catch {
                    continue;
                }

                const token = FindToken(value, 0);
                if (token) {
                    return token;
                }
            }
        }

        return null;
    }

    function FindToken(value, depth) {

        if (!value || typeof value !== 'object' || depth > 3) {
            return null;
        }

        if (typeof value.access_token === 'string' && value.access_token) {
            // expires_at is in seconds (oidc-client convention)
            const expired = typeof value.expires_at === 'number' && value.expires_at * 1000 < Date.now();
            return expired ? null : value.access_token;
        }

        for (const child of Object.values(value)) {
            const token = FindToken(child, depth + 1);
            if (token) {
                return token;
            }
        }

        return null;
    }

    // The API answers fetch requests from userscripts with a bot check
    // (HTTP 403 "Bot challenge not passed", seen in Firefox, also with the
    // page's own fetch). GM_xmlhttpRequest passes, the page fetch is only
    // a fallback
    async function RequestStatuses(token) {

        const attempts = [];
        if (typeof GM_xmlhttpRequest === 'function') {
            attempts.push(['GM_xmlhttpRequest', GmRequestJson]);
        }
        attempts.push(['page fetch', PageFetchJson]);

        let lastError = null;

        for (const [name, attempt] of attempts) {
            try {
                return await attempt(API_URL, token);
            }
            catch (error) {
                console.warn(`${LOG_PREFIX} Request via ${name} failed: ${error.message}`);
                lastError = error;
            }
        }

        throw lastError;
    }

    async function PageFetchJson(url, token) {

        const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

        let init = { headers: { Authorization: `Bearer ${token}` } };

        // Firefox: the page cannot read objects of the userscript sandbox
        if (typeof cloneInto === 'function') {
            init = cloneInto(init, pageWindow);
        }

        const response = await pageWindow.fetch(url, init);
        const text = await response.text();

        return ParseResponse(response.status, text);
    }

    function GmRequestJson(url, token) {

        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                headers: { Authorization: `Bearer ${token}` },
                onload: response => {
                    try {
                        resolve(ParseResponse(response.status, response.responseText));
                    }
                    catch (error) {
                        reject(error);
                    }
                },
                onerror: () => reject(new Error('Network error')),
                ontimeout: () => reject(new Error('Timeout')),
                timeout: 15000,
            });
        });
    }

    function ParseResponse(status, text) {

        if (status < 200 || status >= 300) {
            // The body says whether it is the bot check or an API error
            throw new Error(`HTTP ${status}: ${String(text).slice(0, 200)}`);
        }

        return JSON.parse(text);
    }

    // Returns true if the lists were loaded, false if not logged in or failed
    async function LoadLists() {

        const token = GetAccessToken();
        if (!token) {
            console.warn(`${LOG_PREFIX} Not logged in (no access token found), using the stored lists (${DescribeLists()})`);
            return false;
        }

        try {
            const json = await RequestStatuses(token);

            if (json.result !== 'ok' || !json.statuses || typeof json.statuses !== 'object') {
                throw new Error('Unexpected response');
            }

            const loadedAt = Date.now();

            for (const filter of FILTERS) {
                const ids = Object.keys(json.statuses).filter(id => json.statuses[id] === filter.status);
                filter.ids = new Set(ids);
                filter.loadedAt = loadedAt;
                GM_setValue(filter.listKey, { ids, t: loadedAt });
            }

            console.log(`${LOG_PREFIX} Loaded titles: ${DescribeLists()}`);
            return true;
        }
        catch (error) {
            console.error(`${LOG_PREFIX} Could not load the title lists, using the stored ones (${DescribeLists()}):`, error);
            return false;
        }
    }

    // ---------------------------------------------------------------------
    // Latest updates list
    // ---------------------------------------------------------------------

    // Returns the manga id a link points to, or null
    function GetLinkMangaId(link) {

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

        const match = url.pathname.match(TITLE_LINK_PATTERN);

        return match ? match[1].toLowerCase() : null;
    }

    // All manga ids linked within an element (including the element itself)
    function GetMangaIdsWithin(element) {

        const ids = new Set();
        const links = [...element.querySelectorAll(TITLE_LINK_SELECTOR)];

        if (element.matches(TITLE_LINK_SELECTOR)) {
            links.push(element);
        }

        for (const link of links) {
            const id = GetLinkMangaId(link);
            if (id) {
                ids.add(id);
            }
        }

        return ids;
    }

    // The card is the outermost ancestor that only links to this one title.
    // Its parent is the first element that also contains other titles
    function FindCard(link, mangaId) {

        let card = link;

        for (let depth = 0; depth < MAX_CARD_DEPTH; depth++) {

            const parent = card.parentElement;
            if (!parent || parent === document.body) {
                return null;
            }

            const ids = GetMangaIdsWithin(parent);
            if (ids.size !== 1 || !ids.has(mangaId)) {
                return card;
            }

            card = parent;
        }

        return null;
    }

    function MarkCard(card, mangaId, filter) {

        card.classList.toggle(HIDDEN_CLASS, filter.mode === 'hide');
        card.classList.toggle(DIMMED_CLASS, filter.mode === 'dim');
        card.setAttribute(CARD_ATTRIBUTE, mangaId);
        card.setAttribute(LABEL_ATTRIBUTE, filter.label);
    }

    function UnmarkCard(card) {

        card.classList.remove(HIDDEN_CLASS, DIMMED_CLASS);
        card.removeAttribute(CARD_ATTRIBUTE);
        card.removeAttribute(LABEL_ATTRIBUTE);
    }

    function ScanPage() {

        const active = ACTIVE_PATHS.test(location.pathname);

        // Restore cards that left the page's scope, were reused by the
        // front end for another title or are no longer filtered. The others
        // are marked again, as their status or its mode may have changed
        for (const card of document.querySelectorAll(`[${CARD_ATTRIBUTE}]`)) {

            const mangaId = card.getAttribute(CARD_ATTRIBUTE);

            const filter = GetFilter(mangaId);

            if (!active || !filter || !GetMangaIdsWithin(card).has(mangaId)) {
                UnmarkCard(card);
            }
            else {
                MarkCard(card, mangaId, filter);
            }
        }

        if (!active) {
            return;
        }

        let marked = 0;

        for (const link of document.querySelectorAll(TITLE_LINK_SELECTOR)) {

            const mangaId = GetLinkMangaId(link);
            const filter = mangaId ? GetFilter(mangaId) : null;
            if (!filter) {
                continue;
            }

            if (link.closest(`[${CARD_ATTRIBUTE}="${mangaId}"]`)) {
                continue;
            }

            const card = FindCard(link, mangaId);
            if (card) {
                MarkCard(card, mangaId, filter);
                marked++;
            }
        }

        if (marked > 0) {
            const total = document.querySelectorAll(`[${CARD_ATTRIBUTE}]`).length;
            console.log(`${LOG_PREFIX} Filtered ${marked} entries (${total} on this page)`);
        }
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
                content: attr(${LABEL_ATTRIBUTE});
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
        `;

        document.head.appendChild(style);
    }

    // ---------------------------------------------------------------------
    // Menu
    // ---------------------------------------------------------------------

    function RegisterMenu() {

        for (const filter of FILTERS) {
            GM_registerMenuCommand(
                `${filter.menuLabel}: ${MODE_LABELS[filter.mode]} (click to switch)`,
                () => {
                    filter.mode = filter.mode === 'hide' ? 'dim' : 'hide';
                    GM_setValue(filter.modeKey, filter.mode);
                    ScanPage();
                    console.log(`${LOG_PREFIX} ${filter.menuLabel} switched to "${filter.mode}"`);
                    alert(`MangaDex Update Filter: ${filter.menuLabel} is now "${MODE_LABELS[filter.mode]}".\nReload the page to update this menu label.`);
                }
            );
        }

        GM_registerMenuCommand('Reload title lists', async () => {
            const loaded = await LoadLists();
            ScanPage();
            alert(loaded
                ? `MangaDex Update Filter: titles loaded (${DescribeLists()}).`
                : 'MangaDex Update Filter: could not load the title lists (logged in?). See the browser console.');
        });
    }

    // ---------------------------------------------------------------------
    // Start
    // ---------------------------------------------------------------------

    console.log(`${LOG_PREFIX} Started (${FILTERS.map(filter => `${filter.menuLabel}: ${filter.mode}`).join(', ')}, stored titles: ${DescribeLists()})`);

    InjectStyles();
    RegisterMenu();

    // The stored lists are applied right away, fresh ones follow
    ScanPage();

    if (FILTERS.some(filter => Date.now() - filter.loadedAt > REFRESH_MILLISECONDS)) {
        LoadLists().then(ScanPage);
    }

    // The list is rendered and paged client side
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
