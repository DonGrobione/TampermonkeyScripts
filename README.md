# Tampermonkey Scripts

A collection of my [Tampermonkey](https://www.tampermonkey.net/) userscripts.

## Scripts

| Script | Purpose | Install |
|---|---|---|
| [GuestWiFiAutologin.user.js](Audi/GuestWiFiAutologin.user.js) | Automatically accepts the TOS checkbox and submits the login form on the Monzoon guest WiFi captive portal (deployed at Audi sites) | [Install](https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/Audi/GuestWiFiAutologin.user.js) |
| [HighestQuality.user.js](YouTube/HighestQuality.user.js) | Automatically selects the highest available video quality on YouTube | [Install](https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/YouTube/HighestQuality.user.js) |
| [HideInGamePurchases.user.js](Steam/HideInGamePurchases.user.js) | Hides (or dims) games with in-game purchases on the Steam store and shows a warning on their store pages. Optional (off by default, Tampermonkey menu "Auto-ignore on Steam"): adds every such game to your Steam ignore list, skipping games you own or wishlisted | [Install](https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/Steam/HideInGamePurchases.user.js) |
| [HideDropped.user.js](MangaDex/HideDropped.user.js) | Hides (or dims) titles you marked as "Dropped" in the MangaDex latest updates list. Needs you to be logged in on MangaDex to load your list; the last loaded list is kept for when you are not | [Install](https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/MangaDex/HideDropped.user.js) |
| [ESP-Portal_name.user.js](ESP-Portal/ESP-Portal_name.user.js) | Sets a fixed window title on esp-portal.com so KeePass Auto-Type can reliably identify the window | [Install](https://github.com/DonGrobione/TampermonkeyScripts/raw/refs/heads/main/ESP-Portal/ESP-Portal_name.user.js) |

## Installation

1. Install the [Tampermonkey](https://www.tampermonkey.net/) browser extension.
2. Click the *Install* link in the table above. Tampermonkey opens its installation page.
3. Confirm the installation.

The script keeps itself up to date automatically via the `@updateURL`/`@downloadURL` metadata directives, as long as the repository stays public.

## Tests

[tests/](tests/) contains [Playwright](https://playwright.dev/) tests that load a script into Chromium without Tampermonkey (a small `GM_*` shim stands in for it).

- `offline`: every script, against fixture pages in [tests/fixtures/](tests/fixtures/) (one folder per site) with mocked APIs; no network access, reproducible
- `live`: smoke test of `HideInGamePurchases.user.js` against the real Steam store, needs internet

[tests/helpers/userscript.js](tests/helpers/userscript.js) holds the generic parts (injecting a script, serving fixtures for a site); site-specific mocks go next to it, like [tests/helpers/steam.js](tests/helpers/steam.js).

Run them in the Dev Container (*Dev Containers: Reopen in Container*, then `npm test --prefix tests`), or directly with Docker:

```sh
docker run --rm --ipc=host \
  -v "$PWD:/work" -v tm-tests-node_modules:/work/tests/node_modules \
  -w /work/tests mcr.microsoft.com/playwright:v1.65.2-noble \
  sh -c "npm ci && npx playwright test"
```

Add `--project=offline` or `--project=live` to run only one set. Screenshots of the live run end up in `tests/test-results/`.

## Legal Notice / Impressum

This is a **private, non-commercial hobby project**. It is **not affiliated with or endorsed by** any company, website, or organization mentioned in or used by these scripts.

- All trademarks and product names (e.g. "Audi", "YouTube", "Steam", "MangaDex", "ESP Portal", "KeePass") belong to their respective owners and are used only to identify the sites these scripts work with.
- Using the scripts may violate a website's terms of service or your employer's IT policies — checking this is your responsibility.
- **Not intended for business-critical use.** No warranty; use at your own risk. The author accepts no liability for any damages.

### AI Usage

This project were created with the support of AI tooling.

### License

This project is licensed under the GNU Affero General Public License, version 3 (AGPL-3.0). See [License.md](License.md) for the full license text.