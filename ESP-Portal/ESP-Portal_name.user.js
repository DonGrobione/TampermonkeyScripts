// ==UserScript==
// @name         ESP Portal Window Title
// @namespace    local.esp-portal
// @version      1.1.1
// @author       DonGrobione
// @license      AGPL-3.0-only
// @homepageURL  https://github.com/DonGrobione/TampermonkeyScripts
// @supportURL   https://github.com/DonGrobione/TampermonkeyScripts/issues
// @description  Sets a fixed window title on esp-portal.com so KeePass Auto-Type can reliably identify the window
// @match        https://www.esp-portal.com/*
// @match        https://esp-portal.com/*
// @updateURL    https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/ESP-Portal/ESP-Portal_name.user.js
// @downloadURL  https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/ESP-Portal/ESP-Portal_name.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const TITLE = 'ESP Portal';

    const enforceTitle = () => {
        if (document.title !== TITLE) {
            document.title = TITLE;
        }
    };

    enforceTitle();

    // In case the SPA clears or overwrites the title later on
    const observer = new MutationObserver(enforceTitle);

    observer.observe(document.head || document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
    });
})();
