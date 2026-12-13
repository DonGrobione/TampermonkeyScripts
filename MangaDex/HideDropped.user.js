// ==UserScript==
// @name         MangaDex Hide Dropped Titles
// @namespace    local.mangadex.hidedropped
// @version      1.0.1
// @author       DonGrobione
// @license      AGPL-3.0-only
// @homepageURL  https://github.com/DonGrobione/TampermonkeyScripts
// @supportURL   https://github.com/DonGrobione/TampermonkeyScripts/issues
// @description  Hides (or dims) titles you marked as "Dropped" in the MangaDex latest updates list
// @match        https://mangadex.org/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api.mangadex.org
// @run-at       document-idle
// @updateURL    https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/MangaDex/HideDropped.user.js
// @downloadURL  https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/MangaDex/HideDropped.user.js
// ==/UserScript==

(function () {
    'use strict';

    const LOG_PREFIX = '[MangaDex HideDropped]';

    const API_URL = 'https://api.mangadex.org/manga/status?status=dropped';

    // The dropped list is reloaded when it is older than this
    const REFRESH_MILLISECONDS = 60 * 60 * 1000;

    const DROPPED_KEY = 'dropped';
    const MODE_KEY = 'mode';

    // 'hide' removes dropped titles from view, 'dim' only fades and tags them
    const MODES = ['hide', 'dim'];

    // Pages the script works on (MangaDex is a single page app, so the
    // script runs everywhere and checks the path on every scan)
    const ACTIVE_PATHS = /^\/titles\/latest\/?$/;

    const HIDDEN_CLASS = 'tm-mangadex-dropped-hidden';
    const DIMMED_CLASS = 'tm-mangadex-dropped-dimmed';
    const CARD_ATTRIBUTE = 'data-tm-dropped-card';

    const TITLE_LINK_SELECTOR = 'a[href*="/title/"]';
    const TITLE_LINK_PATTERN = /^\/title\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

    // How far up from a title link the script may walk to find the entry.
    // If no boundary to a neighbouring title is found within this depth,
    // nothing is hidden (safer than hiding the whole list)
    const MAX_CARD_DEPTH = 12;

    let mode = GM_getValue(MODE_KEY, 'hide');
    if (!MODES.includes(mode)) {
        mode = 'hide';
    }

    // { ids: [mangaId, ...], t: timestamp }
    const stored = GM_getValue(DROPPED_KEY, null);
    let dropped = new Set(stored && Array.isArray(stored.ids) ? stored.ids : []);
    let droppedLoadedAt = stored && stored.t ? stored.t : 0;

    // ---------------------------------------------------------------------
    // Dropped list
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
    async function RequestDropped(token) {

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

    // Returns true if the list was loaded, false if not logged in or failed
    async function LoadDropped() {

        const token = GetAccessToken();
        if (!token) {
            console.warn(`${LOG_PREFIX} Not logged in (no access token found), using the stored list (${dropped.size} titles)`);
            return false;
        }

        try {
            const json = await RequestDropped(token);

            if (json.result !== 'ok' || !json.statuses || typeof json.statuses !== 'object') {
                throw new Error('Unexpected response');
            }

            dropped = new Set(Object.keys(json.statuses));
            droppedLoadedAt = Date.now();
            GM_setValue(DROPPED_KEY, { ids: [...dropped], t: droppedLoadedAt });

            console.log(`${LOG_PREFIX} Loaded ${dropped.size} dropped titles`);
            return true;
        }
        catch (error) {
            console.error(`${LOG_PREFIX} Could not load the dropped list, using the stored one (${dropped.size} titles):`, error);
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

    function MarkCard(card, mangaId) {

        card.classList.remove(HIDDEN_CLASS, DIMMED_CLASS);
        card.classList.add(mode === 'hide' ? HIDDEN_CLASS : DIMMED_CLASS);
        card.setAttribute(CARD_ATTRIBUTE, mangaId);
    }

    function UnmarkCard(card) {

        card.classList.remove(HIDDEN_CLASS, DIMMED_CLASS);
        card.removeAttribute(CARD_ATTRIBUTE);
    }

    function ScanPage() {

        const active = ACTIVE_PATHS.test(location.pathname);

        // Restore cards that left the page's scope, were reused by the
        // front end for another title or are no longer dropped
        for (const card of document.querySelectorAll(`[${CARD_ATTRIBUTE}]`)) {

            const mangaId = card.getAttribute(CARD_ATTRIBUTE);

            if (!active || !dropped.has(mangaId) || !GetMangaIdsWithin(card).has(mangaId)) {
                UnmarkCard(card);
            }
        }

        if (!active || dropped.size === 0) {
            return;
        }

        let marked = 0;

        for (const link of document.querySelectorAll(TITLE_LINK_SELECTOR)) {

            const mangaId = GetLinkMangaId(link);
            if (!mangaId || !dropped.has(mangaId)) {
                continue;
            }

            if (link.closest(`[${CARD_ATTRIBUTE}="${mangaId}"]`)) {
                continue;
            }

            const card = FindCard(link, mangaId);
            if (card) {
                MarkCard(card, mangaId);
                marked++;
            }
        }

        if (marked > 0) {
            const total = document.querySelectorAll(`[${CARD_ATTRIBUTE}]`).length;
            console.log(`${LOG_PREFIX} ${mode === 'hide' ? 'Hid' : 'Dimmed'} ${marked} dropped entries (${total} on this page)`);
        }
    }

    function ReapplyMode() {

        for (const card of document.querySelectorAll(`[${CARD_ATTRIBUTE}]`)) {
            MarkCard(card, card.getAttribute(CARD_ATTRIBUTE));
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
                content: 'Dropped';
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

        GM_registerMenuCommand(
            `Mode: ${mode === 'hide' ? 'Hide' : 'Dim'} (click to switch)`,
            () => {
                mode = mode === 'hide' ? 'dim' : 'hide';
                GM_setValue(MODE_KEY, mode);
                ReapplyMode();
                console.log(`${LOG_PREFIX} Mode switched to "${mode}"`);
                alert(`MangaDex Hide Dropped Titles: mode is now "${mode}".\nReload the page to update this menu label.`);
            }
        );

        GM_registerMenuCommand('Reload dropped list', async () => {
            const loaded = await LoadDropped();
            ScanPage();
            alert(loaded
                ? `MangaDex Hide Dropped Titles: ${dropped.size} dropped titles loaded.`
                : 'MangaDex Hide Dropped Titles: could not load the list (logged in?). See the browser console.');
        });
    }

    // ---------------------------------------------------------------------
    // Start
    // ---------------------------------------------------------------------

    console.log(`${LOG_PREFIX} Started (mode: ${mode}, stored dropped titles: ${dropped.size})`);

    InjectStyles();
    RegisterMenu();

    // The stored list is applied right away, a fresh one follows
    ScanPage();

    if (Date.now() - droppedLoadedAt > REFRESH_MILLISECONDS) {
        LoadDropped().then(ScanPage);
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
