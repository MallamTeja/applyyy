/* S23 UI audit, keyboard and dialog items A3, A5, A4 and C4 (2026-11-24).
 *
 * WHY. Four controls worked for a mouse and failed everyone else:
 *  - A3: the Discovered card's description opened the JD dialog on click only (a bare <div onClick>).
 *  - A5: role="dialog" sat on the JD modal's BACKDROP, unlabelled, and Escape did nothing.
 *  - A4: the scan modal (DiscoveryModal) had no dialog role, no label and no Escape.
 *  - C4: Watchlist "Remove" deleted the board on one click, with no confirm and no undo.
 * apps/web has no DOM lib, so each is proven in the built bundle with Playwright and page.route.
 * RED-ON-REVERT: each `it` names its item; undoing that item's fix fails exactly that test.
 *
 * Needs the e2e bundle: cd apps/web && ./node_modules/.bin/vite build --mode e2e (CI builds it first). */

// Strict asserts.
import assert from 'node:assert/strict';
// The Server type only: the shared harness starts it, after() closes it.
import type { Server } from 'node:http';
// beforeEach turns a guard failure into a FAILED test rather than a cancelled one.
import { after, before, beforeEach, describe, it } from 'node:test';
// The browser, already a dependency of this package.
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
// The shared browser-test harness: dist guard, static SPA server, fake session.
import { assertDistIsTestable, seedSession, startDistServer } from './support/e2eDist.ts';

// The operator the fake session signs in as.
const USER = { id: '0f4b24da-e85b-40bb-8606-c81824493b45', aud: 'authenticated', role: 'authenticated', email: 'operator@example.test' };

// One discovered row with every DISCOVERED_JOB_COLUMNS field, so the card renders as live.
const ROW = {
  // The application id.
  id: '7c1f6a52-0d3e-4c8e-9b1a-2f5e8d4c3b11',
  // The lane the page opens on.
  status: 'discovered',
  // A valid timestamptz: the keyset cursor refuses anything else.
  created_at: '2026-11-23T10:00:00.000000+00:00',
  // The joined job.
  job: {
    // The card key and the JD read's id.
    id: '5a0d2c1e-8f4b-4b7a-a1c3-9e6d2f8b7c42',
    // Distinctive, so the dialog's label can be matched exactly.
    title: 'A11y Sentinel Engineer',
    // Card text.
    company_name: 'Example Corp',
    // Location pill.
    location_raw: 'Hyderabad, India',
    // Cascade input.
    locations: ['Hyderabad, India'],
    // Pill.
    work_arrangement: 'onsite',
    // Pill.
    employment_type: 'full_time',
    // The description opener under test renders only when this is non-empty.
    description_preview: 'TypeScript and Node.js backend work on a job pipeline.',
    // Rule input.
    description_requires_degree: false,
    // Career-page link.
    apply_url: 'https://example.test/jobs/2',
    // Provider filter.
    ats_provider: 'greenhouse',
    // SourceBadge.
    discovered_via: 'ats',
    // SourceBadge.
    source_refs: [],
    // Posted pill.
    posted_at: '2026-11-22T10:00:00.000000+00:00',
    // Posted pill trust.
    posted_at_source: 'ats',
    // Rule input.
    min_experience_years: null,
    // Rule input.
    requires_advanced_degree: false,
    // Salary pill.
    salary_min: null,
    // Salary pill.
    salary_max: null,
    // Salary pill.
    salary_currency: null,
    // Still live.
    disappeared_at: null,
  },
};

// One watchlist board, so the table (and its Remove button) renders.
const BOARD = {
  // The id the DELETE filters on.
  id: '3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b',
  // The user's own row.
  user_id: USER.id,
  // Shown in the row and in the confirm sentence.
  company_name: 'Remove Sentinel Co',
  // Shown under the name.
  company_slug: 'remove-sentinel-co',
  // Provider badge.
  ats_provider: 'greenhouse',
  // Token cell.
  board_token: 'removesentinel',
  // Polling, so the toggle reads Pause.
  enabled: true,
  // Never polled.
  last_polled_at: null,
  // No failures pill.
  consecutive_failures: 0,
  // Poll count cell.
  poll_count: 0,
  // Row metadata.
  created_at: '2026-11-20T10:00:00.000000+00:00',
};

describe('S23 a11y: keyboard openers, labelled dialogs, Escape, Remove confirm (2026-11-24)', () => {
  // The static server.
  let server: Server;
  // Where it listens.
  let baseUrl: string;
  // Chromium.
  let browser: Browser;
  // The signed-in context with the Supabase routes.
  let context: BrowserContext;
  // The page every test drives.
  let page: Page;
  // A dist that cannot prove anything, recorded so each test fails by name instead of being cancelled.
  let guardError: Error | undefined;
  // Every DELETE sent to company_watchlist: C4's evidence.
  const watchlistDeletes: string[] = [];
  // The held scout-ats call, released by the A4 test once it has checked Escape mid-run.
  let heldScan: Route | null = null;
  // Native dialogs opened; must stay 0 (repo rule).
  let dialogs = 0;

  // Rethrown per test: a failed before() would CANCEL it, which proves nothing.
  beforeEach(() => {
    // The guard's own message, as the test's failure.
    if (guardError) throw guardError;
  });

  before(async () => {
    // Missing, stale or unconfigured dist: recorded, not thrown.
    guardError = await assertDistIsTestable().then(() => undefined, (e: unknown) => (e instanceof Error ? e : new Error(String(e))));
    // Nothing worth serving.
    if (guardError) return;
    // The shared SPA server on a free loopback port.
    ({ server, base: baseUrl } = await startDistServer());
    // Headless, as CI runs it.
    browser = await chromium.launch({ headless: true });
    // A fresh context for this file.
    context = await browser.newContext();
    // Every Supabase call answered here; nothing reaches the network.
    await context.route('https://*.supabase.co/**', async (route) => {
      // Parsed once.
      const url = new URL(route.request().url());
      // The method decides read vs write.
      const method = route.request().method();
      // The session's user.
      if (url.pathname.endsWith('/auth/v1/user')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(USER) });
      // The scan: held open, so the A4 test can press Escape while the modal is running.
      if (url.pathname.endsWith('/functions/v1/scout-ats')) {
        // Kept for the test to release.
        heldScan = route;
        // Not answered here.
        return undefined;
      }
      // C4: a DELETE is logged and answered as PostgREST does with no return body.
      if (url.pathname.endsWith('/rest/v1/company_watchlist') && method === 'DELETE') {
        // The filter the write carried, so the test can name which row went.
        watchlistDeletes.push(url.search);
        // 204 No Content.
        return route.fulfill({ status: 204, body: '' });
      }
      // The watchlist read: the one board.
      if (url.pathname.endsWith('/rest/v1/company_watchlist') && method === 'GET') {
        // A window of one.
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/1' }, body: JSON.stringify([BOARD]) });
      }
      // The Discovered lane's list read (it embeds the job): the one row.
      if (url.pathname.endsWith('/rest/v1/applications') && (url.searchParams.get('select') ?? '').includes('job:job_id')) {
        // A window of one.
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/1' }, body: JSON.stringify([ROW]) });
      }
      // The JD modal's full-description read (maybeSingle wants one object).
      if (url.pathname.endsWith('/rest/v1/jobs') && (url.searchParams.get('select') ?? '') === 'description_raw') {
        // One object, as PostgREST answers a single-object request.
        return route.fulfill({ status: 200, contentType: 'application/vnd.pgrst.object+json', body: JSON.stringify({ description_raw: 'Full JD text for the a11y sentinel.' }) });
      }
      // Every other read: empty, as PostgREST answers "nothing".
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: '[]' });
    });
    // The stored session supabase-js reads on boot.
    await seedSession(context, USER.id);
    // The page.
    page = await context.newPage();
    // Counted AND dismissed, so a native dialog fails by name instead of hanging the run.
    page.on('dialog', (dialog) => {
      // Counted first.
      dialogs += 1;
      // Dismissed.
      void dialog.dismiss().catch(() => {});
    });
  });

  after(async () => {
    // A still-held scan would keep the page busy; abort it.
    if (heldScan) await (heldScan as Route).abort().catch(() => {});
    // Each closed only if it was opened.
    if (page) await page.close().catch(() => {});
    // The context.
    if (context) await context.close().catch(() => {});
    // The browser.
    if (browser) await browser.close().catch(() => {});
    // The server.
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /* Opens /discovered on the All tab and returns the sentinel card's description opener. */
  async function openDiscoveredDescription() {
    // The page under test.
    await page.goto(`${baseUrl}/discovered`, { waitUntil: 'domcontentloaded' });
    // The All tab, so the card does not depend on how an empty rule set classifies it.
    await page.getByRole('tab', { name: /^All / }).click();
    // The card, found by its distinctive title.
    const card = page.locator('article.job-card').filter({ hasText: 'A11y Sentinel Engineer' });
    // Bounded, so a failure names this wait.
    await card.waitFor({ timeout: 15_000 });
    // The opener under test.
    return card.locator('.job-card__description');
  }

  it('A3: the description opens the JD dialog from the keyboard (Enter and Space)', async () => {
    // The opener.
    const opener = await openDiscoveredDescription();
    // Announced as a button, so a screen-reader user knows it acts.
    assert.equal(await opener.getAttribute('role'), 'button');
    // Focus it: a bare div is not focusable, so focus() leaves it unfocused.
    await opener.focus();
    // Proven focused, so Enter goes to it and not to <body>.
    assert.equal(await opener.evaluate((el) => el === document.activeElement), true, 'the description opener cannot take focus');
    // Enter activates it.
    await page.keyboard.press('Enter');
    // The JD dialog's own close button appears; bounded.
    await page.locator('.jd-modal').waitFor({ timeout: 5_000 });
    // Closed by its Close button, so this test does not depend on A5's Escape.
    await page.locator('.jd-modal').getByRole('button', { name: 'Close' }).click();
    // Gone.
    await page.locator('.jd-modal').waitFor({ state: 'detached', timeout: 5_000 });
    // Space activates it too (the button contract).
    await opener.focus();
    // Space.
    await page.keyboard.press(' ');
    // Open again.
    await page.locator('.jd-modal').waitFor({ timeout: 5_000 });
    // Closed for the next test.
    await page.locator('.jd-modal').getByRole('button', { name: 'Close' }).click();
    // No native dialog.
    assert.equal(dialogs, 0);
  });

  it('A5: the JD dialog role sits on .jd-modal, is labelled by the job title, and Escape closes it', async () => {
    // The opener.
    const opener = await openDiscoveredDescription();
    // Opened by mouse, so this test does not depend on A3.
    await opener.click();
    // The dialog, by role, with the job title as its accessible name.
    const dialog = page.getByRole('dialog', { name: 'A11y Sentinel Engineer' });
    // Bounded: no labelled dialog fails here.
    await dialog.waitFor({ timeout: 5_000 });
    // The role is on the panel, not the backdrop.
    assert.match((await dialog.getAttribute('class')) ?? '', /\bjd-modal\b/);
    // The backdrop carries no dialog role.
    assert.equal(await page.locator('.jd-modal-backdrop').getAttribute('role'), null);
    // Escape closes it.
    await page.keyboard.press('Escape');
    // Gone; bounded.
    await page.locator('.jd-modal').waitFor({ state: 'detached', timeout: 5_000 });
  });

  it('A4: the scan modal is a labelled dialog; Escape closes it only when no scan is running', async () => {
    // The watchlist page, which opens DiscoveryModal in watchlist mode.
    await page.goto(`${baseUrl}/watchlist`, { waitUntil: 'domcontentloaded' });
    // The scan button enables once the one board has loaded.
    const scanButton = page.getByRole('button', { name: 'Scan Watchlist Boards Now' });
    // Bounded wait for the enabled state.
    await page.locator('button:has-text("Scan Watchlist Boards Now"):not([disabled])').waitFor({ timeout: 15_000 });
    // Opened.
    await scanButton.click();
    // A dialog named by its heading.
    const dialog = page.getByRole('dialog', { name: 'Scan Watchlist ATS Boards' });
    // Bounded: no labelled dialog fails here.
    await dialog.waitFor({ timeout: 5_000 });
    // It is the modal panel itself.
    assert.match((await dialog.getAttribute('class')) ?? '', /\bdiscovery-modal\b/);
    // Modal, so assistive tech treats the page behind as inert.
    assert.equal(await dialog.getAttribute('aria-modal'), 'true');
    // Escape while idle closes it.
    await page.keyboard.press('Escape');
    // Gone; bounded.
    await page.locator('.discovery-modal').waitFor({ state: 'detached', timeout: 5_000 });

    // Running: reopened and started, with the scan call held open by the route.
    await scanButton.click();
    // Started.
    await page.getByRole('button', { name: 'Start Watchlist Scan' }).click();
    // The running state is on screen (the close button hides then).
    await page.locator('.discovery-step--running').waitFor({ timeout: 10_000 });
    // Escape mid-run.
    await page.keyboard.press('Escape');
    // Given a beat to (wrongly) close; a short fixed wait is the only way to observe a non-event.
    await page.waitForTimeout(300);
    // Still open: closing mid-run would hide a scan that is still writing.
    assert.equal(await page.locator('.discovery-modal').count(), 1, 'Escape closed the scan modal while a scan was running');
    // The held scan released as a network failure, so the modal goes idle.
    await (heldScan as Route | null)?.abort();
    // Released once.
    heldScan = null;
    // Idle again.
    await page.locator('.discovery-step--running').waitFor({ state: 'detached', timeout: 10_000 });
    // Now Escape closes it.
    await page.keyboard.press('Escape');
    // Gone.
    await page.locator('.discovery-modal').waitFor({ state: 'detached', timeout: 5_000 });
  });

  it('C4: Watchlist Remove sends no DELETE until its inline Confirm is clicked', async () => {
    // The watchlist page.
    await page.goto(`${baseUrl}/watchlist`, { waitUntil: 'domcontentloaded' });
    // The row's Remove button; bounded.
    const remove = page.getByRole('button', { name: 'Remove', exact: true });
    // Loaded.
    await remove.waitFor({ timeout: 15_000 });
    // Clicked once.
    await remove.click();
    // The inline confirm appears; on the old one-click delete it never does, so this wait fails.
    const cancel = page.getByRole('button', { name: /^Cancel: / });
    // Bounded.
    await cancel.waitFor({ timeout: 5_000 });
    // Nothing deleted yet: the confirm is the only door to the write.
    assert.deepEqual(watchlistDeletes, [], 'Remove deleted the board before Confirm');
    // Cancel writes nothing.
    await cancel.click();
    // Still nothing.
    assert.deepEqual(watchlistDeletes, []);
    // Armed again.
    await remove.click();
    // Confirmed.
    await page.getByRole('button', { name: /^Confirm: / }).click();
    // The row goes once the DELETE answers; bounded.
    await page.getByText('Remove Sentinel Co', { exact: true }).waitFor({ state: 'detached', timeout: 5_000 });
    // Exactly one DELETE, filtered to this board.
    assert.deepEqual(watchlistDeletes, [`?id=eq.${BOARD.id}`]);
    // No native dialog.
    assert.equal(dialogs, 0);
  });
});
