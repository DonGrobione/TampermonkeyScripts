// Playwright configuration for the userscript tests.
// offline: all scripts against fixture pages with mocked APIs (reproducible)
// live:    smoke test against the real Steam store (needs internet)

const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
    timeout: 60 * 1000,
    reporter: [['list']],
    outputDir: 'test-results',
    use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1600, height: 1000 },
        locale: 'de-DE',
        // Steam's Content Security Policy would block the injected script
        bypassCSP: true,
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
    },
    projects: [
        {
            name: 'offline',
            testDir: './offline',
        },
        {
            name: 'live',
            testDir: './live',
            retries: 1,
        },
    ],
});
