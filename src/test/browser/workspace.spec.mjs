import { test, expect } from '@playwright/test';

async function openNavigation(page) {
  const toggle = page.locator('#sidebar-toggle');
  if ((await page.viewportSize()).width <= 760) {
    if (await toggle.isVisible()) {
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    } else {
      await page.locator('#search-toggle').click();
    }
  } else {
    if (await toggle.isVisible()) {
      while (await toggle.getAttribute('data-mode') !== 'expanded') await toggle.click();
    } else if (await toggle.getAttribute('data-mode') !== 'expanded') {
      await page.keyboard.press('Control+Backslash');
    }
  }
}


let pageErrors;
test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  // Startup and editing must work without any external CDN or font request.
  await page.route('https://**/*', (route) => route.abort());
});
test.afterEach(() => expect(pageErrors).toEqual([]));

async function openWorkspace(page) {
  await page.goto('/');
  await expect(page.locator('#workspace-loading')).toBeHidden();
  await expect(page.locator('#workspace-error')).toBeHidden();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const skipTour = page.locator('#onboarding-dialog[open] #onboarding-skip');
  if (await skipTour.isVisible()) await skipTour.click();
}
async function mutate(page, method, url, data) {
  const csrf = await (await page.request.get('/api/auth/csrf')).json();
  const response = await page.request.fetch(url, {
    method, headers: { [csrf.headerName]: csrf.token }, data,
  });
  expect(response.ok(), `${method} ${url}: ${response.status()}`).toBeTruthy();
  return response.status() === 204 ? null : response.json();
}
async function createDocument(page, title, content = '') {
  const entry = await mutate(page, 'POST', '/api/documents');
  return mutate(page, 'PUT', `/api/documents/${entry.id}`, { title, content });
}
async function saved(page) {
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
}

test('startup failure shows recovery and retry opens the workspace', async ({ page }) => {
  await page.route('**/appdocs.js*', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#workspace-error')).toBeVisible();
  await expect(page.locator('#workspace-error-message')).toContainText("OrbitBot couldn't start");
  await expect(page.locator('#workspace-loading')).toBeHidden();
  await page.unroute('**/appdocs.js*');
  await page.locator('#workspace-retry').click();
  await expect(page.locator('#welcome-state')).toBeVisible();
});

test('search crawlers can discover public pages and preview images without running the editor', async ({ request }) => {
  const canonical = 'https://www.orbitbot.in';
  const home = await (await request.get('/')).text();
  expect(home).toContain(`rel="canonical" href="${canonical}/"`);
  expect(home).toContain('"@type": "WebSite"');
  expect(home).toContain('href="/landing.html"');
  expect(home).toContain(`property="og:image" content="${canonical}/social-preview.png"`);

  const robots = await (await request.get('/robots.txt')).text();
  expect(robots).toContain('Disallow: /api/');
  expect(robots).toContain(`Sitemap: ${canonical}/sitemap.xml`);
  const sitemap = await (await request.get('/sitemap.xml')).text();
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
  expect(urls).toContain(`${canonical}/landing.html`);
  for (const url of urls) {
    expect(url.startsWith(`${canonical}/`)).toBeTruthy();
    const response = await request.get(new URL(url).pathname);
    expect(response.ok(), url).toBeTruthy();
    expect(await response.text()).toContain(`rel="canonical" href="${url}"`);
  }
  for (const image of ['/favicon.png', '/social-preview.png']) {
    const response = await request.get(image);
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toBe('image/png');
  }
});

test('stalled session request times out with a retry action', async ({ page }) => {
  await page.route('**/api/auth/session', () => {});
  await page.goto('/');
  await expect(page.locator('#workspace-error')).toBeVisible({ timeout: 16000 });
  await expect(page.locator('#workspace-error-message')).toContainText('timed out');
  await expect(page.locator('#workspace-retry')).toBeVisible();
});

test('home opens, creates a document, and shows recent notes and favorites', async ({ page }) => {
  await openWorkspace(page);
  await expect(page).toHaveTitle(/OrbitBot/);
  await expect(page.getByRole('link', { name: 'OrbitBot home', exact: true })).toBeVisible();
  await expect(page.locator('#home-empty')).toBeVisible();
  await page.locator('#welcome-create').click();
  const title = page.getByRole('textbox', { name: 'Document title', exact: true });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('');
  await expect(title).toHaveAttribute('placeholder', 'Untitled');
  await page.keyboard.type('My first note');
  await expect(title).toHaveValue('My first note');
  await page.locator('.tiptap-content').fill('A thought to return to.');
  await saved(page);
  await openNavigation(page);
  await page.locator('#workspace-home').click();
  await expect(page.locator('#home-summary')).toHaveText('1 document in your space');
  await expect(page.locator('#home-recent')).toContainText('My first note');
  await expect(page.locator('#home-recent')).toContainText('A thought to return to.');
  await expect(page.locator('#home-favorites')).toContainText('Star any document to keep it close.');
  await page.locator('#home-recent .home-document-favorite').click();
  await expect(page.locator('#home-recent .home-document-favorite')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#home-favorites')).toContainText('My first note');
  await expect(page.locator('#document-list .document-favorite-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#document-list .document-favorite-toggle').click();
  await expect(page.locator('#home-favorites')).toContainText('Star any document to keep it close.');
  await page.locator('#home-recent .home-document-favorite').click();
  await page.locator('#home-recent .home-document-open').click();
  await expect(page.locator('#title-input')).toHaveValue('My first note');
  await expect(page.locator('#home-favorites')).toContainText('My first note');
});

test('untitled notes display a placeholder and export using the first line without renaming the note', async ({ page }) => {
  await openWorkspace(page);
  const legacyNote = await mutate(page, 'POST', '/api/documents', { content: '<p>Legacy note</p>' });
  expect(legacyNote.title).toBe('Untitled');
  await page.reload();
  const recentNote = page.locator(`#home-recent [data-document-id="${legacyNote.id}"] .home-document-open`);
  await expect(recentNote).toHaveAccessibleName('Open document: Legacy note');
  await recentNote.click();

  const title = page.getByRole('textbox', { name: 'Document title', exact: true });
  await expect(title).toHaveValue('');
  await title.click();
  await page.keyboard.type('My own heading');
  await expect(title).toHaveValue('My own heading');
  await saved(page);

  await title.fill('');
  await title.press('Enter');
  const body = page.getByRole('textbox', { name: 'Document body', exact: true });
  await expect(body).toBeFocused();
  await body.fill('First draft idea');
  await body.press('Enter');
  await page.keyboard.type('More detail goes here.');

  await page.getByLabel('Share and export document', { exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-export-format="txt"]').click(),
  ]);
  expect(download.suggestedFilename()).toBe('First draft idea.txt');
  await expect(title).toHaveValue('');
  const stored = await (await page.request.get(`/api/documents/${legacyNote.id}`)).json();
  expect(stored.title).toBe('');
  await page.reload();
  await expect(recentNote).toHaveAccessibleName('Open document: First draft idea');
  await recentNote.click();
  await expect(title).toHaveValue('');
  await expect(body).toContainText('More detail goes here.');
});

test('browser Back returns from a document to the workspace and Forward restores it', async ({ page }) => {
  await page.route('**/previous-website', (route) => route.fulfill({
    contentType: 'text/html', body: '<h1>Previous website</h1>',
  }));
  await page.goto('/previous-website');
  await openWorkspace(page);
  await page.locator('#sidebar-toggle').click();
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-compact/);
  await page.locator('#welcome-create').click();
  await page.locator('#title-input').fill('Return to my workspace');
  await page.locator('.tiptap-content').fill('Keep this note when I go back.');
  await saved(page);

  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('#sidebar-resize-handle')).toBeHidden();
  await page.goBack();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-compact/);
  await expect(page.locator('#home-recent')).toContainText('Return to my workspace');
  await page.goForward();
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('#title-input')).toHaveValue('Return to my workspace');
  await expect(page.locator('.tiptap-content')).toHaveText('Keep this note when I go back.');
  await page.goBack();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Previous website' })).toBeVisible();
});

for (const width of [320, 1280]) {
  test(`Back to workspace stays available in focus mode at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openWorkspace(page);
    await page.locator('#welcome-create').click();
    await page.locator('.tiptap-content').fill('Back without leaving OrbitBot.');
    await saved(page);
    await page.locator('#focus-toggle').click();
    const back = page.getByRole('button', { name: 'Back to workspace', exact: true });
    await expect(back).toBeInViewport();
    await back.click();
    await expect(page.locator('#welcome-state')).toBeVisible();
    await expect(page.locator('.app-shell')).not.toHaveClass(/focus-mode/);
    await expect(back).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('browser Back and Forward preserve edits while a save is pending', async ({ page }) => {
  await openWorkspace(page);
  await page.locator('#welcome-create').click();
  await page.locator('.tiptap-content').fill('An earlier saved version.');
  await saved(page);
  const [entry] = await (await page.request.get('/api/documents')).json();
  let releaseSave;
  const held = new Promise((resolve) => { releaseSave = resolve; });
  await page.route(`**/api/documents/${entry.id}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    await held;
    await route.continue();
  });
  try {
    await page.locator('.tiptap-content').fill('My edits are still syncing.');
    await page.goBack();
    await expect(page.locator('#welcome-state')).toBeVisible({ timeout: 1000 });
    await page.goForward();
    await expect(page.locator('.tiptap-content')).toHaveText('My edits are still syncing.');
    releaseSave();
    await saved(page);
    const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
    expect(stored.content).toContain('My edits are still syncing.');
  } finally { releaseSave(); }
});

test('browser Back stays in the editor when edits cannot be saved anywhere', async ({ page }) => {
  await openWorkspace(page);
  await page.locator('#welcome-create').click();
  await page.locator('.tiptap-content').fill('A saved starting point.');
  await saved(page);
  await page.evaluate(() => {
    window.originalStorageSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('orbitbot.document-draft')) throw new DOMException('Storage full', 'QuotaExceededError');
      return window.originalStorageSetItem.call(this, key, value);
    };
  });
  await page.route('**/api/documents/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.locator('.tiptap-content').fill('Keep these unsaved edits open.');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'error');
  await page.goBack();
  await expect(page.locator('.tiptap-content')).toHaveText('Keep these unsaved edits open.');
  await expect.poll(() => page.evaluate(() => window.history.state?.orbitbotView?.documentId)).toBeTruthy();
  await page.evaluate(() => { Storage.prototype.setItem = window.originalStorageSetItem; });
  await page.unroute('**/api/documents/*');
  await page.locator('#retry-sync').click();
  await saved(page);
  await page.goBack();
  await expect(page.locator('#welcome-state')).toBeVisible();
});

test('history skips an archived document and can still return to an earlier document', async ({ page }) => {
  await openWorkspace(page);
  await page.locator('#welcome-create').click();
  await page.locator('#title-input').fill('Earlier document');
  await saved(page);
  await openNavigation(page);
  await page.locator('#new-document').click();
  await expect(page.locator('#title-input')).toHaveValue('');
  await page.locator('#title-input').fill('Archived document');
  await saved(page);
  await openNavigation(page);
  await page.getByRole('button', { name: 'Open document: Archived document', exact: true }).hover();
  await openNavigation(page);
  await page.getByLabel('Actions for Archived document', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#title-input')).toHaveValue('Earlier document');
});

test('history cannot reopen an account document after logout', async ({ page }) => {
  await openWorkspace(page);
  await page.locator('#welcome-create').click();
  await page.locator('.tiptap-content').fill('Private account writing.');
  await saved(page);
  await openNavigation(page);
  await page.locator('#guest-signup').click();
  await page.locator('#account-name-input').fill('Navigation tester');
  await page.locator('#account-email-input').fill(`navigation-${Date.now()}@example.test`);
  await page.locator('#account-password-input').fill('NavigationTestPass123!');
  const login = page.waitForResponse('**/api/auth/login');
  await page.locator('#account-submit').click();
  expect((await login).status()).toBe(204);
  await expect(page.locator('#account-dialog')).not.toBeVisible();
  await expect(page.locator('.tiptap-content')).toHaveText('Private account writing.');
  await page.keyboard.press('Alt+n');
  await page.locator('#quick-capture textarea').fill('Private second note.');
  await page.locator('#quick-capture [type=submit]').click();
  await page.locator('#split-open').click();
  await page.locator('#note-picker .space-results button').click();
  await expect(page.locator('#split-content')).toContainText('Private second note.');
  await openNavigation(page);
  await page.locator('#account-menu-trigger').click();
  let resumeSession;
  const paused = new Promise(resolve => { resumeSession = resolve; });
  await page.route('**/api/auth/session', async route => {
    await paused;
    await route.continue();
  }, { times: 1 });
  try {
    await page.locator('#account-logout').click();
    await expect(page.locator('#workspace-loading')).toBeVisible();
    await expect(page.locator('#split-page')).toBeHidden();
    await expect(page.locator('#split-page')).not.toContainText('Private second note.');
  } finally { resumeSession(); }
  await expect(page.locator('#workspace-loading')).toBeHidden();
  await expect(page.locator('#home-summary')).toHaveText('0 documents in your space');
  await page.goBack();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await expect(page.locator('#home-summary')).toHaveText('0 documents in your space');
  await page.goForward();
  await expect(page.locator('#editor')).toBeHidden();
  await expect(page.locator('#home-recent')).not.toContainText('Private account writing.');
});

test('local edits survive reload and sync on reconnect without false success', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Original');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await page.route('**/api/documents/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.locator('#title-input').fill('Unsynced draft');
  await page.locator('.tiptap-content').fill('Keep these offline edits.');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'local');
  await page.reload();
  await expect(page.locator('#workspace-loading')).toBeHidden();
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'local');
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await expect(page.locator('#title-input')).toHaveValue('Unsynced draft');
  await expect(page.locator('#save-status-text')).toContainText('Waiting to sync');
  await page.unroute('**/api/documents/*');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await saved(page);
  const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(stored.title).toBe('Unsynced draft');
  expect(stored.content).toContain('Keep these offline edits.');
});

test('trash restores content and permanently deletes only after confirmation', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Recover me', '<p>A note worth keeping.</p>');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#delete-document').click();
  await expect(page.locator(`#document-tree-${entry.id}`)).toHaveCount(0);
  await openNavigation(page);
  await page.locator('#open-trash').click();
  await page.getByRole('button', { name: 'Restore: Recover me', exact: true }).click();
  await expect(page.locator('#trash-list')).toContainText('Trash is empty');
  await page.locator('#trash-close').click();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await expect(page.locator('.tiptap-content')).toContainText('A note worth keeping.');
  await page.locator('#delete-document').click();
  await openNavigation(page);
  await page.locator('#open-trash').click();
  await page.getByRole('button', { name: 'Delete permanently: Recover me', exact: true }).click();
  await expect(page.locator('#trash-list')).toContainText('Trash is empty');
  expect((await page.request.get(`/api/documents/${entry.id}`)).status()).toBe(404);
});

test('sort and tree collapse persist; search reveals matching descendants', async ({ page }) => {
  await openWorkspace(page);
  const parent = await createDocument(page, 'Zebra');
  const child = await createDocument(page, 'Apple');
  await createDocument(page, 'Middle');
  await mutate(page, 'PUT', `/api/documents/${child.id}/organization`, { parentId: parent.id, favorite: false });
  await page.reload();
  await page.locator('#document-sort').selectOption('title');
  await expect(page.locator('#document-list > .document-tree > li > .document-tree-row .document-item-title')).toHaveText(['Middle', 'Zebra']);
  await page.locator('#collapse-all').click();
  await expect(page.locator(`#document-tree-${child.id}`)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#document-sort')).toHaveValue('title');
  await expect(page.locator(`#document-tree-${child.id}`)).toHaveCount(0);
  await page.locator('#search').fill('Apple');
  await expect(page.locator(`#document-tree-${child.id}`)).toBeVisible();
  await page.locator('#search').fill('');
  await page.locator('#expand-all').click();
  await expect(page.locator(`#document-tree-${child.id}`)).toBeVisible();
  await page.locator(`[data-tree-toggle="${parent.id}"]`).click();
  await expect(page.locator(`#document-tree-${child.id}`)).toHaveCount(0);
  await page.locator('#document-sort').selectOption('created');
  await expect(page.locator('#document-list > .document-tree > li > .document-tree-row .document-item-title')).toHaveText(['Middle', 'Zebra']);
});

test('theme switching and persisted preferences never block startup', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openWorkspace(page);
  for (const mode of ['light', 'dark', 'system']) {
    await openNavigation(page);
    await page.locator('#account-menu-trigger').click();
    await page.locator('#account-theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    await page.reload();
    await expect(page.locator('#welcome-state')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
  }
});

test('guest guidance explains storage and signup transfers notes and Trash', async ({ page }) => {
  await openWorkspace(page);
  await expect(page.locator('#guest-notice')).toContainText('linked to this browser session');
  await page.locator('#guest-notice summary').click();
  await expect(page.locator('#guest-notice')).toContainText('30 days');
  const active = await createDocument(page, 'Guest note', '<p>Take this into my account.</p>');
  const trashed = await createDocument(page, 'Guest trash');
  await mutate(page, 'DELETE', `/api/documents/${trashed.id}`);
  await page.reload();
  await openNavigation(page);
  await page.locator('#guest-signup').click();
  await expect(page.locator('#account-dialog-eyebrow')).toHaveText('Your OrbitBot');
  await expect(page.locator('#account-dialog-copy')).toContainText('including Trash');
  await page.locator('#account-name-input').fill('Workspace tester');
  await page.locator('#account-email-input').fill(`workspace-${Date.now()}@example.test`);
  await page.locator('#account-password-input').fill('BrowserTestPass123!');
  await page.locator('#account-submit').click();
  await expect(page.locator('#account-dialog')).not.toBeVisible();
  await expect(page.locator('#guest-notice')).not.toBeVisible();
  await expect(page.locator(`#document-tree-${active.id}`)).toBeVisible();
  await openNavigation(page);
  await page.locator('#open-trash').click();
  await expect(page.locator('#trash-list')).toContainText('Guest trash');
  await page.locator('#trash-close').click();
  await openNavigation(page);
  await page.locator('#account-menu-trigger').click();
  await page.locator('#account-logout').click();
  await expect(page.locator('#guest-notice')).toBeVisible();
  await expect(page.locator('#home-summary')).toHaveText('0 documents in your space');
  await expect(page.locator(`#document-tree-${active.id}`)).toHaveCount(0);
});

test('account switching is blocked while server changes are unsynced', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Guest pending edits');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await page.route('**/api/documents/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.locator('#title-input').fill('Only in this browser');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'local');
  await openNavigation(page);
  await page.locator('#guest-signup').click();
  await page.locator('#account-name-input').fill('Workspace tester');
  await page.locator('#account-email-input').fill(`pending-${Date.now()}@example.test`);
  await page.locator('#account-password-input').fill('BrowserTestPass123!');
  await page.locator('#account-submit').click();
  await expect(page.locator('#account-form-error')).toContainText('Sync your pending changes');
  expect((await (await page.request.get('/api/auth/session')).json()).authenticated).toBe(false);
});

test('workspace home and Trash work at mobile width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page);
  await expect(page.locator('#welcome-create')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#sidebar-toggle').click();
  await openNavigation(page);
  await page.locator('#open-trash').click();
  await expect(page.locator('#trash-dialog')).toBeVisible();
  await expect(page.locator('#trash-list')).toContainText('Trash is empty');
  await page.locator('#trash-close').click();
  await page.locator('#sidebar-toggle').click();
  await openNavigation(page);
  await page.locator('#workspace-home').click();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await page.locator('#sidebar-toggle').click();
  await openNavigation(page);
  await page.locator('#guest-signup').click();
  await expect(page.locator('#account-name-input')).toBeEditable();
  await page.locator('#account-dialog-close').click();
});

test.describe('mobile editor controls', () => {
  test.use({ isMobile: true, hasTouch: true });

  test('touch dragging from the gutter still reorders blocks', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWorkspace(page);
    await createDocument(page, 'Touch reorder', '<p>First block</p><p>Second block</p>');
    await page.reload();
    await page.locator('#home-recent .home-document-open').click();
    const paragraphs = page.locator('#editor .tiptap-content > p');
    await paragraphs.first().tap();
    const handle = await page.locator('#block-drag-button').boundingBox();
    const target = await paragraphs.nth(1).boundingBox();
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }],
    });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height - 2 }],
    });
    await expect(page.locator('#block-drop-indicator')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(paragraphs).toHaveText(['Second block', 'First block']);
    await expect(page.locator('#block-drop-indicator')).toBeHidden();
    await saved(page);
  });

  for (const width of [320, 390, 760]) {
    test(`block and table controls leave text clear at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await openWorkspace(page);
      const entry = await createDocument(page, 'Mobile controls',
        '<p>Writing should stay clear of every control on my phone.</p>'
        + '<p>This paragraph sits directly above a table.</p>'
        + '<table><tbody><tr><td><p>First cell</p></td><td><p>Second cell</p></td></tr>'
        + '<tr><td><p>Third cell</p></td><td><p>Fourth cell</p></td></tr></tbody></table>'
        + '<p>More writing below the table.</p>');
      await page.reload();
      await page.locator('#home-recent .home-document-open').click();
      const editor = page.locator('#editor .tiptap-content');
      const paragraph = editor.locator(':scope > p').first();
      await paragraph.tap();
      const blockControls = page.locator('#block-controls');
      await expect(blockControls).toBeVisible();
      const blockBounds = await blockControls.boundingBox();
      const textBounds = await paragraph.boundingBox();
      expect(blockBounds.x).toBeGreaterThanOrEqual(0);
      expect(blockBounds.x + blockBounds.width).toBeLessThanOrEqual(textBounds.x - 4);

      // The gutter button remains usable on touch screens.
      await page.locator('#block-insert-button').tap();
      await expect(page.locator('#slash-command-menu')).toBeVisible();
      await editor.press('Escape');
      await editor.locator('td p').first().tap();
      const tableControls = page.locator('#table-controls');
      await expect(tableControls).toBeVisible();
      const menuBounds = await tableControls.boundingBox();
      const previousBounds = await editor.locator(':scope > p').filter({ hasText: 'directly above' }).boundingBox();
      const tableBounds = await editor.locator('table').boundingBox();
      expect(menuBounds.y).toBeGreaterThanOrEqual(previousBounds.y + previousBounds.height + 4);
      expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(tableBounds.y);
      expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(width);
      await page.getByRole('button', { name: 'Table actions', exact: true }).tap();
      await page.getByRole('menuitem', { name: 'Insert row below', exact: true }).tap();
      await expect(editor.locator('tr')).toHaveCount(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await saved(page);
      expect((await (await page.request.get(`/api/documents/${entry.id}`)).json()).content).toContain('First cell');
    });
  }
});

test('an older save response cannot overwrite edits typed while it was pending', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Initial note');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  let releaseFirstSave;
  const firstSaveGate = new Promise((resolve) => { releaseFirstSave = resolve; });
  let firstSaveSeen;
  const firstSave = new Promise((resolve) => { firstSaveSeen = resolve; });
  let delayed = false;
  await page.route('**/api/documents/*', async (route) => {
    if (route.request().method() === 'PUT' && !delayed) {
      delayed = true;
      firstSaveSeen();
      await firstSaveGate;
    }
    await route.continue();
  });
  await page.locator('#title-input').fill('Earlier edit');
  await firstSave;
  await page.locator('#title-input').fill('Latest edit');
  releaseFirstSave();
  await saved(page);
  await expect(page.locator('#title-input')).toHaveValue('Latest edit');
  expect((await (await page.request.get(`/api/documents/${entry.id}`)).json()).title).toBe('Latest edit');
});

test('failed browser storage never claims local edits are saved', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Storage verification');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('orbitbot.document-draft')) throw new DOMException('Storage full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await page.route('**/api/documents/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.locator('#title-input').fill('Not saved yet');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#save-status-text')).toContainText('Changes not saved');
  await page.unroute('**/api/documents/*');
  await page.locator('#retry-sync').click();
  await saved(page);
  expect((await (await page.request.get(`/api/documents/${entry.id}`)).json()).title).toBe('Not saved yet');
});

test('archived notes remain reachable and can be restored from Archive', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Put away for later', '<p>Keep this archive body.</p>');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).hover();
  await openNavigation(page);
  await page.getByLabel('Actions for Put away for later', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.locator(`#document-tree-${entry.id}`)).toHaveCount(0);
  await openNavigation(page);
  await page.locator('#open-archive').click();
  await expect(page.locator('#archive-list')).toContainText('Put away for later');
  await page.getByLabel('Unarchive: Put away for later', { exact: true }).click();
  await expect(page.locator('#archive-list')).toContainText('Archive is empty');
  await page.locator('#archive-close').click();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await expect(page.locator('#editor .tiptap-content')).toContainText('Keep this archive body.');
});

test('selection toolbar applies and toggles text styles and headings', async ({ page }) => {
  await openWorkspace(page);
  await page.locator('#welcome-create').click();
  const editor = page.locator('#editor .tiptap-content');
  await editor.fill('Format this text');
  // Select the text itself so the editor's automatic trailing paragraph stays outside the selection.
  for (const character of 'Format this text') {
    await editor.press('Shift+ArrowLeft');
  }
  const toolbar = page.getByRole('toolbar', { name: 'Text formatting', exact: true });
  await expect(toolbar).toBeVisible();

  for (const [label, tag] of [
    ['Bold', 'strong'], ['Italic', 'em'], ['Underline', 'u'],
    ['Strikethrough', 's'], ['Inline code', 'code'],
  ]) {
    const button = toolbar.getByRole('button', { name: label, exact: true });
    await button.click();
    await expect(editor.locator(tag)).toHaveText('Format this text');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(editor.locator(tag)).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-pressed', 'false');
  }
  for (const level of [1, 2, 3]) {
    const button = toolbar.getByRole('button', { name: `H${level}`, exact: true });
    await button.click();
    await expect(editor.locator(`h${level}`)).toHaveText('Format this text');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(editor.locator('p').first()).toHaveText('Format this text');
    await expect(editor.locator(`h${level}`)).toHaveCount(0);
  }
  await saved(page);
});

test('selection toolbar colors, highlights and links persist after reload', async ({ page }) => {
  await openWorkspace(page);
  await page.locator('#welcome-create').click();
  const editor = page.locator('#editor .tiptap-content');
  await editor.fill('Keep my formatting');
  await editor.press('ControlOrMeta+a');
  const toolbar = page.getByRole('toolbar', { name: 'Text formatting', exact: true });

  await toolbar.getByRole('button', { name: 'Text color', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Text color #d44c47', exact: true }).click();
  await expect(editor.locator('span')).toHaveCSS('color', 'rgb(212, 76, 71)');
  await toolbar.getByRole('button', { name: 'Highlight', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Highlight #fef3c7', exact: true }).click();
  await expect(editor.locator('mark')).toHaveCSS('background-color', 'rgb(254, 243, 199)');
  await toolbar.getByRole('button', { name: 'Link', exact: true }).click();
  const linkEditor = page.getByRole('form', { name: 'Edit link', exact: true });
  await linkEditor.getByRole('textbox', { name: 'Link URL', exact: true }).fill('https://example.com/toolbar');
  await linkEditor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/toolbar');
  await saved(page);
  const [entry] = await (await page.request.get('/api/documents')).json();
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/toolbar');
  await expect(editor.locator('span')).toHaveCSS('color', 'rgb(212, 76, 71)');
  await expect(editor.locator('mark')).toHaveCSS('background-color', 'rgb(254, 243, 199)');

  await editor.click();
  await editor.press('ControlOrMeta+a');
  await toolbar.getByRole('button', { name: 'Text color', exact: true }).click();
  await page.locator('#text-color-palette').getByRole('button', { name: 'Default', exact: true }).click();
  await expect(editor.locator('span[style*="color"]')).toHaveCount(0);
  await toolbar.getByRole('button', { name: 'Highlight', exact: true }).click();
  await page.locator('#highlight-palette').getByRole('button', { name: 'Default', exact: true }).click();
  await expect(editor.locator('mark')).toHaveCount(0);
  await toolbar.getByRole('button', { name: 'Link', exact: true }).click();
  await linkEditor.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(editor.locator('a')).toHaveCount(0);
  await saved(page);
});

test('rich formatting, version previews, restore and document details work together', async ({ page }) => {
  await openWorkspace(page);
  const html = '<h1>Rich heading</h1><p><strong>Bold text</strong> <u>Underlined text</u> <a href="https://example.com">A link</a> <span style="color: #ff0000">Color text</span></p><table><tbody><tr><td><p>Cell one</p></td><td><p>Cell two</p></td></tr></tbody></table>';
  const entry = await createDocument(page, 'Original rich note', html);
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await expect(page.locator('#editor h1')).toHaveText('Rich heading');
  await expect(page.locator('#editor strong')).toHaveText('Bold text');
  await expect(page.locator('#editor u')).toHaveText('Underlined text');
  await expect(page.locator('#editor a')).toHaveAttribute('href', 'https://example.com');
  await expect(page.locator('#editor td')).toHaveCount(2);
  await expect(page.locator('#title-input')).toHaveValue('Original rich note');
  await page.locator('#title-input').fill('Later rich note');
  await saved(page);
  await page.getByLabel('Share and export document', { exact: true }).click();
  await page.locator('#open-history').click();
  await page.locator('#version-list button').filter({ hasText: 'Revision 2 ·' }).click();
  await expect(page.locator('#version-preview h1')).toHaveText('Rich heading');
  await expect(page.locator('#version-preview td')).toHaveCount(2);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#version-restore').click();
  await expect(page.locator('#history-dialog')).not.toBeVisible();
  await expect(page.locator('#title-input')).toHaveValue('Original rich note');
  await page.getByLabel('Share and export document', { exact: true }).click();
  await page.locator('#open-document-details').click();
  await page.locator('#document-icon-input').fill('🌿');
  await page.locator('#document-details-save').click();
  await expect(page.locator('#document-details-dialog')).not.toBeVisible();
  await expect(page.locator(`#document-tree-${entry.id} .document-item-icon`)).toHaveText('🌿');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  await expect(page.locator('#editor strong')).toHaveText('Bold text');
  await expect(page.locator('#editor td')).toHaveCount(2);
});

test('conflicting edits can be recovered as a copy without overwriting server content', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Shared starting point', '<p>Original body</p>');
  await page.reload();
  await openNavigation(page);
  await page.locator(`#document-tree-${entry.id}`).click();
  const current = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  await mutate(page, 'PUT', `/api/documents/${entry.id}`, { title: 'Other device title', content: '<p>Other device body</p>', revision: current.revision });
  await page.locator('#title-input').fill('This browser title');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#retry-sync')).toHaveText('Resolve changes');
  await page.locator('#retry-sync').click();
  await page.locator('#conflict-copy').click();
  await expect(page.locator('#conflict-dialog')).not.toBeVisible();
  await expect(page.locator('#title-input')).toHaveValue('This browser title (recovered copy)');
  const server = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(server.title).toBe('Other device title');
  expect(server.content).toContain('Other device body');
  await saved(page);
});

test('slow signup prevents duplicate submissions and login can be retried after a bad password', async ({ page }) => {
  await openWorkspace(page);
  await openNavigation(page);
  await page.locator('#guest-signup').click();
  const email = `auth-flow-${Date.now()}@example.test`;
  const password = 'AuthFlowTestPass123!';
  await page.locator('#account-name-input').fill('Auth flow tester');
  await page.locator('#account-email-input').fill(email);
  await page.locator('#account-password-input').fill(password);
  let signupRequests = 0;
  let releaseSignup;
  const held = new Promise((resolve) => { releaseSignup = resolve; });
  await page.route('**/api/auth/signup', async (route) => {
    signupRequests += 1;
    await held;
    await route.continue();
  });
  await page.locator('#account-submit').click();
  await expect(page.locator('#account-submit')).toBeDisabled();
  await expect(page.locator('#account-submit')).toHaveText('Creating account…');
  await expect(page.locator('#account-mode-toggle')).toBeDisabled();
  await expect(page.locator('#account-form')).toHaveAttribute('aria-busy', 'true');
  await page.locator('#account-form').dispatchEvent('submit');
  const login = page.waitForResponse('**/api/auth/login');
  releaseSignup();
  expect((await login).status()).toBe(204);
  await expect(page.locator('#account-dialog')).not.toBeVisible();
  expect(signupRequests).toBe(1);
  await openNavigation(page);
  await page.locator('#account-menu-trigger').click();
  await page.locator('#account-logout').click();
  await expect(page.locator('#guest-notice')).toBeVisible();
  await page.locator('#guest-login').click();
  await page.locator('#account-email-input').fill(email);
  await page.locator('#account-password-input').fill('WrongPassword123!');
  await page.locator('#account-submit').click();
  await expect(page.locator('#account-form-error')).toHaveText('Invalid email or password');
  await expect(page.locator('#account-submit')).toBeEnabled();
  await expect(page.locator('#account-submit')).toHaveText('Log in');
  await page.locator('#account-password-input').fill(password);
  await page.locator('#account-submit').click();
  await expect(page.locator('#account-dialog')).not.toBeVisible();
  await expect(page.locator('#account-menu-name')).toHaveText('Auth flow tester');
});

test('recent cards open before refresh finishes and a delayed response cannot replace newer edits', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Open recent immediately', '<p>Previously saved content.</p>');
  await page.reload();
  let releaseRefresh;
  const held = new Promise((resolve) => { releaseRefresh = resolve; });
  await page.route(`**/api/documents/${entry.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  try {
    await page.locator('#home-recent .home-document-open').click();
    await expect(page.locator('#editor')).toBeVisible({ timeout: 1000 });
    await expect(page.locator('#title-input')).toHaveValue('Open recent immediately');
    await page.locator('#editor .tiptap-content').fill('New edits made while refresh is pending.');
    await saved(page);
    const refreshed = page.waitForResponse((response) => response.url().endsWith(`/api/documents/${entry.id}`) && response.request().method() === 'GET');
    releaseRefresh();
    await (await refreshed).finished();
    // Another save must use the latest revision, even after that older GET arrives.
    await page.locator('#title-input').fill('Latest recent edits');
    await saved(page);
    const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
    expect(stored.title).toBe('Latest recent edits');
    expect(stored.content).toContain('New edits made while refresh is pending.');
    await expect(page.locator('#editor .tiptap-content')).toContainText('New edits made while refresh is pending.');
  } finally { releaseRefresh(); }
});

test('a recent card remains clickable when a background save completes during the click', async ({ page }) => {
  await openWorkspace(page);
  const entry = await createDocument(page, 'Keep my recent edits', '<p>Earlier content.</p>');
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(page.locator('#editor')).toBeVisible();
  let releaseSave;
  const held = new Promise((resolve) => { releaseSave = resolve; });
  await page.route(`**/api/documents/${entry.id}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  try {
    await page.locator('#editor .tiptap-content').fill('My recent edits are still syncing.');
    await openNavigation(page);
    await page.locator('#workspace-home').click();
    await expect(page.locator('#welcome-state')).toBeVisible({ timeout: 1000 });
    const card = page.locator('#home-recent .home-document-open');
    const bounds = await card.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    releaseSave();
    await saved(page);
    await page.mouse.up();
    await expect(page.locator('#editor')).toBeVisible({ timeout: 1000 });
    await expect(page.locator('#editor .tiptap-content')).toContainText('My recent edits are still syncing.');
  } finally { releaseSave(); }
});
