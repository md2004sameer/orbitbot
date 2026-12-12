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


let errors;
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://**/*', route => route.abort());
});
test.afterEach(() => expect(errors).toEqual([]));

async function open(page) {
  await page.goto('/');
  await expect(page.locator('#workspace-loading')).toBeHidden();
  await expect(page.locator('#workspace-error')).toBeHidden();
}
async function mutate(page, method, path, data) {
  const csrf = await (await page.request.get('/api/auth/csrf')).json();
  const response = await page.request.fetch(path, { method, data, headers: { [csrf.headerName]: csrf.token } });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBeTruthy();
  return response.status() === 204 ? null : response.json();
}
async function note(page, content = '<p>Start here.</p>', title = 'Writing room') {
  await open(page);
  const entry = await mutate(page, 'POST', '/api/documents', { title, content });
  await page.reload();
  await page.locator('#home-recent .home-document-open').filter({ hasText: title }).click();
  await expect(page.locator('#editor-dock')).toBeVisible();
  return entry;
}
async function saved(page) {
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
}
function writingTools(page) {
  return page.getByRole('toolbar', { name: 'Writing tools', exact: true });
}
async function insert(page, label) {
  await writingTools(page).getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menu', { name: 'Insert', exact: true }).getByRole('menuitem', { name: label, exact: true }).click();
}
const richBlocks = '<details open><summary>Project notes</summary><div data-type="detailsContent"><p>Nested writing stays here.</p></div></details>'
  + '<p>November 18, 2026</p><img src="https://images.example.test/diagram.png" alt="Architecture sketch"><p>After the image.</p>';

test('existing HTML stays unchanged, long titles grow, and Enter moves into the body', async ({ page }) => {
  const entry = await note(page, '<p>Existing <strong>bold</strong> writing.</p>');
  expect((await (await page.request.get(`/api/documents/${entry.id}`)).json()).revision).toBe(entry.revision);
  await page.setViewportSize({ width: 390, height: 844 });
  const title = page.getByRole('textbox', { name: 'Document title', exact: true });
  const long = 'A long document title that wraps naturally and gives every thought enough room to grow';
  await title.fill(long);
  const dimensions = await title.evaluate(el => ({ height: el.clientHeight, line: parseFloat(getComputedStyle(el).lineHeight) }));
  expect(dimensions.height).toBeGreaterThan(dimensions.line * 2);
  await title.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Document body', exact: true })).toBeFocused();
  await saved(page);
  const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(stored.title).toBe(long);
  expect(stored.title).not.toContain('\n');
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(title).toHaveValue(long);
  expect((await title.boundingBox()).height).toBeGreaterThan(dimensions.line * 2);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(async () => (await title.boundingBox()).height).toBeLessThan(dimensions.height);
});

test('dark, light and system themes use neutral surfaces without altering document colors', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await note(page, '<p><span style="color: #d44c47">Chosen color</span> <mark data-color="#fef3c7" style="background-color: #fef3c7">Chosen highlight</mark></p>');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(10, 10, 10)');
  await expect(page.locator('.sidebar')).toHaveCSS('background-color', 'rgb(25, 25, 25)');
  for (const [theme, color] of [['light', 'rgb(247, 247, 244)'], ['dark', 'rgb(10, 10, 10)'], ['system', 'rgb(10, 10, 10)']]) {
    await openNavigation(page);
    await page.locator('#account-menu-trigger').click();
    await page.locator('#account-theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('body')).toHaveCSS('background-color', color);
    await expect(page.locator('.tiptap-content span')).toHaveCSS('color', 'rgb(212, 76, 71)');
    await expect(page.locator('.tiptap-content mark')).toHaveCSS('background-color', 'rgb(254, 243, 199)');
    await openNavigation(page);
    if (await page.locator('#account-theme').isVisible()) await page.locator('#account-menu-trigger').click();
  }
});

test('workspace controls remain available without a top bar', async ({ page }) => {
  await note(page);
  await expect(page.locator('.topbar')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Workspace controls' })).toBeVisible();
  await expect(page.locator('#workspace-back')).toBeVisible();
  await expect(page.locator('#save-status')).toBeVisible();
  await expect(page.locator('#wide-page-toggle')).toBeVisible();
  await expect(page.locator('#focus-toggle')).toBeVisible();
  await expect(page.locator('#delete-document')).toBeEnabled();
  await page.getByLabel('Share and export document', { exact: true }).click();
  await expect(page.locator('.document-actions-menu')).toBeVisible();
});

test('slash menu has the requested order, keyboard selection, filtering and empty state', async ({ page }) => {
  await note(page, '<p></p>');
  const editor = page.locator('#editor .tiptap-content');
  await editor.fill('/');
  const menu = page.getByRole('listbox', { name: 'Block commands', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.locator('.slash-command-title')).toHaveText([
    'Heading 1', 'Heading 2', 'Heading 3', 'Table', 'Dropdown', 'Bulleted list', 'Checklist',
    'Code block', 'Date', 'Divider', 'Image', 'Numbered list', 'Quote', 'Callout',
  ]);
  for (let index = 0; index < 13; index++) await editor.press('ArrowDown');
  const active = menu.getByRole('option', { name: 'Callout', exact: true });
  await expect(active).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toHaveAttribute('aria-activedescendant', await active.getAttribute('id'));
  const bounds = await menu.boundingBox();
  const optionBounds = await active.boundingBox();
  expect(optionBounds.y + optionBounds.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  await editor.fill('/zzzzzz');
  await expect(page.locator('#slash-command-empty')).toHaveText('No matching commands');
  await editor.fill('/todo');
  await expect(menu.getByRole('option')).toHaveCount(1);
  await editor.press('Enter');
  await expect(editor.locator('ul[data-type="taskList"]')).toBeVisible();
  await expect(editor).not.toContainText('/todo');
  await expect(editor).toBeFocused();
});

test('slashes in URLs and code stay literal, Escape dismisses, and IME keys do not execute commands', async ({ page }) => {
  await note(page, '<p></p>');
  const editor = page.locator('.tiptap-content');
  await editor.fill('https://example.com/a/b');
  await expect(page.locator('#slash-command-menu')).toBeHidden();
  await editor.fill('/code');
  await editor.press('Enter');
  await expect(editor.locator('pre')).toBeVisible();
  await editor.pressSequentially('/table');
  await expect(page.locator('#slash-command-menu')).toBeHidden();
  await expect(editor.locator('pre')).toContainText('/table');
  await writingTools(page).getByRole('button', { name: /^Text style/ }).click();
  await page.locator('#editor-command-menu').getByRole('menuitemradio', { name: 'Body text', exact: true }).click();
  await editor.fill('/table');
  await editor.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await expect(editor.locator('table')).toHaveCount(0);
  await expect(editor).toHaveText('/table');
  await editor.press('Escape');
  await expect(page.locator('#slash-command-menu')).toBeHidden();
});

test('bottom toolbar inserts and transforms blocks without a slash query', async ({ page }) => {
  await note(page, '<p>Keep these words.</p>');
  const editor = page.locator('.tiptap-content');
  await editor.click();
  const toolbar = writingTools(page);
  await toolbar.getByRole('button', { name: 'Text style Body text', exact: true }).click();
  await page.locator('#editor-command-menu').getByRole('menuitemradio', { name: 'Heading 2', exact: true }).click();
  await expect(editor.locator('h2')).toHaveText('Keep these words.');
  await expect(toolbar.getByRole('button', { name: 'Text style Heading 2', exact: true })).toBeVisible();
  await editor.press('ControlOrMeta+End');
  await insert(page, 'Table');
  await expect(editor.locator('table')).toBeVisible();
  await expect(editor.locator('td')).toHaveCount(9);
  await editor.locator('td p').first().click();
  await editor.pressSequentially('A cell');
  await editor.press('ControlOrMeta+Enter');
  await toolbar.getByRole('button', { name: 'Lists', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Checklist', exact: true }).click();
  await expect(editor.locator('[data-type="taskList"]')).toBeVisible();
  await expect(editor.locator('h2')).toHaveText('Keep these words.');
  await saved(page);
});

test('writing tools format before typing and apply and undo links from the dock', async ({ page }) => {
  await note(page, '<p></p>');
  const editor = page.locator('.tiptap-content');
  const toolbar = writingTools(page);
  const labels = ['Text style Body text', 'Bold', 'Italic', 'Lists', 'Link', 'Insert', 'Undo', 'Open AI Assistant'];
  for (const [index, label] of labels.entries()) {
    await expect(toolbar.getByRole('button').nth(index)).toHaveAccessibleName(label);
  }
  await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await editor.focus();
  await editor.press('Alt+F10');
  await expect(toolbar.getByRole('button', { name: 'Text style Body text', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await toolbar.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await toolbar.getByRole('button', { name: 'Italic', exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('Draft heading');
  await expect(editor.locator('h2 strong em')).toHaveText('Draft heading');
  await saved(page);

  await editor.press('ControlOrMeta+a');
  await toolbar.getByRole('button', { name: 'Link', exact: true }).click();
  await page.getByRole('textbox', { name: 'Link URL', exact: true }).fill('https://example.com/heading');
  await page.getByRole('form', { name: 'Edit link', exact: true }).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/heading');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor.locator('a')).toHaveCount(0);
  await expect(editor.locator('h2')).toHaveText('Draft heading');

  await editor.press('ArrowRight');
  await editor.press('Enter');
  await toolbar.getByRole('button', { name: 'Link', exact: true }).click();
  await page.getByRole('textbox', { name: 'Link URL', exact: true }).fill('https://example.com/reference');
  await page.getByRole('textbox', { name: 'Link text (optional)', exact: true }).fill('Reference');
  await page.getByRole('form', { name: 'Edit link', exact: true }).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(editor.getByRole('link', { name: 'Reference', exact: true })).toHaveAttribute('href', 'https://example.com/reference');
  await saved(page);
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(editor.locator('h2 strong em')).toHaveText('Draft heading');
  await expect(editor.getByRole('link', { name: 'Reference', exact: true })).toBeVisible();
});

test('date insertion uses the saved cursor and the selected local calendar day', async ({ page }) => {
  await note(page, '<p>Before after</p>');
  const editor = page.locator('.tiptap-content');
  await editor.fill('Before after');
  for (let index = 0; index < 5; index++) await editor.press('ArrowLeft');
  await insert(page, 'Date');
  await expect(page.locator('#editor-dock')).toBeHidden();
  await page.getByLabel('Date', { exact: true }).fill('2026-11-18');
  await page.locator('#editor-insert-dialog').getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(editor).toHaveText('Before November 18, 2026after');
  await expect(editor).toBeFocused();
  await saved(page);
});

test('image dialog validates HTTPS and keeps a readable failure state after reload', async ({ page }) => {
  const entry = await note(page, '<p>Before the photo.</p>');
  await page.locator('.tiptap-content').press('ControlOrMeta+End');
  await insert(page, 'Image');
  await page.getByLabel('HTTPS image URL', { exact: true }).fill('http://images.example.test/missing.png');
  await page.locator('#editor-insert-dialog').getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(page.locator('#editor-insert-error')).toContainText('HTTPS');
  await page.getByLabel('HTTPS image URL', { exact: true }).fill('https://images.example.test/missing.png');
  await page.getByLabel('Alt text (optional)', { exact: true }).fill('A useful photo description');
  await page.locator('#editor-insert-dialog').getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(page.locator('.editor-image figcaption[role="status"]')).toHaveText("Image couldn't load: A useful photo description");
  await saved(page);
  const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(stored.content).toContain('<img');
  expect(stored.contentJson.content.some(node => node.type === 'image')).toBe(true);
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(page.locator('.editor-image figcaption[role="status"]')).toContainText('A useful photo description');
  const text = await (await page.request.get(`/api/documents/${entry.id}/export/txt`)).text();
  expect(text).toContain('A useful photo description (https://images.example.test/missing.png)');
});

test('switching documents cancels an open insertion dialog', async ({ page }) => {
  const entry = await note(page);
  await insert(page, 'Image');
  await page.getByLabel('HTTPS image URL', { exact: true }).fill('https://images.example.test/photo.png');
  await page.goBack();
  await expect(page.locator('#welcome-state')).toBeVisible();
  await expect(page.locator('#editor-insert-dialog')).not.toBeVisible();
  const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(stored.content).not.toContain('<img');
});

test('dropdown open state, nested content, images and dates survive reload and duplication', async ({ page }) => {
  const entry = await note(page, richBlocks, 'Persistent blocks');
  const editor = page.locator('#editor .tiptap-content');
  await expect(editor.locator('summary')).toHaveText('Project notes');
  await editor.locator('[data-type="detailsContent"] p').fill('Updated nested writing.');
  await editor.getByRole('button', { name: 'Collapse dropdown', exact: true }).click();
  await saved(page);
  const stored = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(stored.contentJson.content.find(node => node.type === 'details').attrs.open).toBe(false);
  expect(stored.content).toContain('<details>');
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(editor.getByRole('button', { name: 'Expand dropdown', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Expand dropdown', exact: true }).click();
  await expect(editor.locator('[data-type="detailsContent"]')).toContainText('Updated nested writing.');
  await saved(page);
  await openNavigation(page);
  await page.getByRole('button', { name: 'Open document: Persistent blocks', exact: true }).hover();
  await openNavigation(page);
  await page.getByLabel('Actions for Persistent blocks', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect(page.locator('#title-input')).toHaveValue('Persistent blocks (copy)');
  await expect(editor.locator('summary')).toHaveText('Project notes');
  await expect(editor.locator('.editor-image img')).toHaveAttribute('src', 'https://images.example.test/diagram.png');
  await expect(editor).toContainText('November 18, 2026');
});

test('new blocks retain content through history restoration and offline draft recovery', async ({ page }) => {
  const entry = await note(page, richBlocks, 'Recover these blocks');
  const editor = page.locator('#editor .tiptap-content');
  await editor.click();
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('A later plain version.');
  await saved(page);
  await page.getByLabel('Share and export document', { exact: true }).click();
  await page.locator('#open-history').click();
  await page.locator('#version-list button').filter({ hasText: 'Revision 1 ·' }).click();
  await expect(page.locator('#version-restore')).toHaveText('Restore revision 1');
  await expect(page.locator('#version-preview summary')).toHaveText('Project notes');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#version-restore').click();
  await expect(page.locator('#history-dialog')).not.toBeVisible();
  await expect(editor.locator('summary')).toHaveText('Project notes');
  await page.route('**/api/documents/*', route => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await editor.locator('[data-type="detailsContent"] p').fill('Offline nested writing.');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'local');
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(editor.locator('[data-type="detailsContent"]')).toContainText('Offline nested writing.');
  await expect(editor.locator('.editor-image img')).toHaveAttribute('src', 'https://images.example.test/diagram.png');
  await expect(editor).toContainText('November 18, 2026');
  await page.unroute('**/api/documents/*');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await saved(page);
  const text = await (await page.request.get(`/api/documents/${entry.id}/export/txt`)).text();
  expect(text).toContain('Project notes');
  expect(text).toContain('Offline nested writing.');
  expect(text).toContain('Architecture sketch (https://images.example.test/diagram.png)');
  await openNavigation(page);
  await page.locator('#workspace-home').click();
  await page.locator('#search').fill('Architecture sketch');
  await expect(page.locator(`#document-tree-${entry.id}`)).toBeVisible();
});

test('dropdown insertion works from slash and toolbar, and whole-block reordering can be undone', async ({ page }) => {
  await note(page, '<p>First paragraph.</p><p></p>');
  const editor = page.locator('.tiptap-content');
  await editor.locator(':scope > p').last().fill('/toggle');
  await editor.press('Enter');
  await expect(editor.locator('summary')).toBeVisible();
  await editor.locator('summary').fill('A movable dropdown');
  await editor.locator('[data-type="detailsContent"] p').fill('Keep its nested content.');
  await editor.press('Alt+ArrowUp');
  await expect(editor.locator(':scope > :first-child')).toHaveAttribute('data-type', 'details');
  await editor.press('ControlOrMeta+z');
  await expect(editor.locator(':scope > p').first()).toHaveText('First paragraph.');
  await expect(editor.locator('[data-type="detailsContent"]')).toContainText('Keep its nested content.');
  await editor.press('ControlOrMeta+End');
  await insert(page, 'Dropdown');
  await expect(editor.locator('summary')).toHaveCount(2);
});

test('AI Assistant opens from the writing dock and supports selected text', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  await note(page, '<p>Improve this sentence.</p>');
  await page.locator('#ai-assistant-button').click();
  await expect(page.locator('#ai-assistant-panel')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message OrbitBot AI' })).toBeVisible();
  await expect(page.locator('#ai-assistant-context')).toContainText('this document');
  await expect(page.locator('#ai-assistant-usage')).toHaveText('5 of 5 daily AI requests remaining · Resets at 00:00 UTC');
  await page.keyboard.press('Escape');
  await expect(page.locator('#ai-assistant-panel')).toBeHidden();

  const editor = page.locator('#content-input');
  await editor.locator('p').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await expect(page.locator('#formatting-toolbar')).toBeVisible();
  await page.locator('[data-ai-ask]').click();
  await expect(page.locator('#ai-assistant-panel')).toBeVisible();
  await expect(page.locator('#ai-assistant-context')).toContainText('selected text');
});

test('AI Assistant quotes selected text and supports using the reply', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await note(page, '<p>Quoted line for focused help.</p><p>Private second paragraph.</p>');
  let requestBody;
  await page.route('**/api/documents/*/ai', async (route) => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ answer: 'Here is a thoughtful reply.', revision: requestBody.revision }),
    });
  });

  const editor = page.locator('#content-input');
  await editor.locator('p').first().click();
  await editor.locator('p').first().evaluate((paragraph) => {
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
  });
  await page.locator('[data-ai-ask]').click();

  const selection = page.locator('#ai-assistant-selection');
  await expect(selection).toBeVisible();
  await expect(page.locator('#ai-assistant-selection-quote')).toHaveText('Quoted line for focused help.');
  await selection.getByRole('button', { name: 'Generate a reply' }).click();
  await expect(page.locator('#ai-assistant-input')).toHaveValue('Write a thoughtful reply to the selected text.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('#ai-assistant-messages')).toContainText('Here is a thoughtful reply.');
  expect(requestBody.scope).toBe('selected');
  expect(requestBody.selectedText).toBe('Quoted line for focused help.');
  expect(requestBody.instruction).toBe('Write a thoughtful reply to the selected text.');
  expect(requestBody.includeDocumentContext).toBe(false);
  expect(requestBody.structure).toBeUndefined();
  expect(requestBody.selectedStructure).not.toContain('Private second paragraph');
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Here is a thoughtful reply.');
  await page.getByRole('button', { name: 'Insert below selection' }).click();
  await expect(editor.locator('p')).toHaveText([
    'Quoted line for focused help.', 'Here is a thoughtful reply.', 'Private second paragraph.',
  ]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor.locator('p')).toHaveText(['Quoted line for focused help.', 'Private second paragraph.']);

  await page.getByLabel('Include document context').check();
  await selection.getByRole('button', { name: 'Generate a reply' }).click();
  await page.locator('#ai-assistant-input').press('Enter');
  await expect.poll(() => requestBody.includeDocumentContext).toBe(true);
  expect(requestBody.structure).toContain('Private second paragraph');
  await expect(page.locator('.ai-message-assistant')).toHaveCount(2);

  await selection.getByRole('button', { name: 'Clear' }).click();
  await expect(selection).toBeHidden();
  await expect(page.locator('#ai-assistant-context')).toHaveText('Using this document');
  await expect(page.locator('#ai-assistant-input')).toHaveAttribute('placeholder', 'Message OrbitBot AI…');
});

test('AI can stop, retry the original prompt, and jump to a cited heading', async ({ page }) => {
  const entry = await note(page, '<h2>Budget</h2><p>The December budget is ready.</p>');
  const requests = [];
  let releaseFirst;
  const first = new Promise(resolve => { releaseFirst = resolve; });
  await page.route('**/api/documents/*/ai', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await first;
      await route.fulfill({ json: { answer: 'Cancelled answer' } }).catch(() => {});
      return;
    }
    if (requests.length === 2) {
      await route.fulfill({ status: 503, json: { message: 'The assistant is temporarily unavailable.' } });
      return;
    }
    await route.fulfill({ json: {
      answer: 'The budget is ready.', revision: entry.revision, limitedContext: true,
      sources: [{ id: 'S1', label: 'Budget' }],
    } });
  });
  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Is the budget ready?');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('#ai-request-error')).toHaveText('Response stopped.');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  releaseFirst();
  await expect(page.locator('#ai-request-error')).toHaveText('The assistant is temporarily unavailable.');
  await expect(page.locator('.ai-message-assistant')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.ai-message-assistant')).toContainText('The budget is ready.');
  expect(requests.map(request => request.instruction)).toEqual(Array(3).fill('Is the budget ready?'));
  expect(requests.map(request => request.conversation)).toEqual([[], [], []]);
  await expect(page.locator('.ai-message-user')).toHaveCount(1);
  await expect(page.locator('.ai-message-assistant')).toContainText('Based on excerpts from this document.');
  await page.getByRole('link', { name: 'Budget', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Document body' })).toBeFocused();
  expect(await page.evaluate(() => document.getSelection().anchorNode.parentElement.closest('h2')?.textContent))
    .toBe('Budget');
});

test('AI answers can be inserted as native document blocks and undone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await note(page, '<p>Keep this introduction.</p><p></p>');
  const answer = [
    '## Launch plan', '', 'Start with **the draft**.', '', 'Send it for review.', '', '---', '',
    '1. Review the outline', '   - Check the dates', '2. Share the draft', '',
    'Task | Status', '--- | ---', 'Review | Ready', 'Publish |',
  ].join('\n');
  await page.route('**/api/documents/*/ai', route => route.fulfill({ json: { answer, operations: [] } }));
  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Write a launch plan.');
  await page.locator('#ai-assistant-input').press('Enter');

  const reply = page.locator('.ai-message-assistant').last();
  await expect(reply.locator('table th').first()).toHaveText('Task');
  const editor = page.getByRole('textbox', { name: 'Document body' });
  await expect(editor.locator('h2')).toHaveCount(0);
  await reply.getByRole('button', { name: 'Insert into document' }).click();
  await expect(page.locator('#ai-assistant-panel')).toBeHidden();
  await expect(editor.locator(':scope > h2')).toHaveText('Launch plan');
  await expect(editor.locator(':scope > p')).toHaveText([
    'Keep this introduction.', 'Start with the draft.', 'Send it for review.', '',
  ]);
  await expect(editor.locator('p strong')).toHaveText('the draft');
  await expect(editor.locator('hr')).toHaveCount(1);
  await expect(editor.locator('ol > li > ul > li')).toHaveText('Check the dates');
  await expect(editor.locator('table tr').last().locator('td')).toHaveText(['Publish', '']);
  await saved(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor.locator(':scope > p')).toHaveText(['Keep this introduction.', '']);
  await expect(editor.locator('h2, ol, table')).toHaveCount(0);
});

test('AI Accept preserves paragraph breaks and rich text in a multi-block rewrite', async ({ page }) => {
  await note(page, '<p>Old introduction.</p><p>Old second paragraph.</p>');
  await page.route('**/api/documents/*/ai', route => route.fulfill({ json: {
    answer: 'I prepared a rewrite.',
    changes: [{
      anchor: 'Old introduction.\nOld second paragraph.',
      replacement: '**New** introduction.\n\nNew second paragraph with a [link](https://example.test).',
      summary: 'Rewrite both paragraphs',
    }],
  } }));
  const editor = page.getByRole('textbox', { name: 'Document body' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.locator('[data-ai-ask]').click();
  await page.locator('#ai-assistant-input').fill('Rewrite both paragraphs.');
  await page.locator('#ai-assistant-input').press('Enter');
  const proposal = page.locator('.ai-review-card');
  await expect(proposal.locator('.ai-review-inserted p')).toHaveCount(2);
  await proposal.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(editor.locator(':scope > p')).toHaveText(['New introduction.', 'New second paragraph with a link.']);
  await expect(editor.locator('strong')).toHaveText('New');
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.test');
});

test('AI document proposals can be accepted one at a time', async ({ page }) => {
  await note(page, '<p>Keep this introduction.</p>');
  await page.route('**/api/documents/*/ai', route => {
    const structure = JSON.parse(route.request().postDataJSON().structure);
    const target = { kind: 'block', blockId: structure.document.content[0].attrs.blockId };
    const insertions = ['First section', 'Second section'].map(title => ({
      action: 'insert_content', target: { kind: 'document_end' }, format: 'markdown',
      content: `## ${title}\n\nText for ${title.toLowerCase()}.`,
    }));
    return route.fulfill({ json: { operations: [...insertions,
      { action: 'insert_content', target: { kind: 'document_end' }, content: '**Ready** to publish.' },
      { action: 'set_heading', target, attributes: { level: 3 } },
      { action: 'set_alignment', target, attributes: { alignment: 'center' } },
    ] } });
  });
  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Add two sections.');
  await page.locator('#ai-assistant-input').press('Enter');
  const proposals = page.locator('.ai-operation-review-card');
  await expect(proposals).toHaveCount(5);
  await expect(proposals.first().locator('h2')).toHaveText('First section');
  for (const count of [4, 3, 2, 1, 0]) {
    await proposals.first().getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(proposals).toHaveCount(count);
  }
  const editor = page.getByRole('textbox', { name: 'Document body' });
  await expect(editor.locator('h2')).toHaveText(['First section', 'Second section']);
  await expect(editor.locator(':scope > p')).toHaveText([
    'Text for first section.', 'Text for second section.', 'Ready to publish.',
  ]);
  await expect(editor.locator('p strong')).toHaveText('Ready');
  await expect(editor.locator('h3')).toHaveText('Keep this introduction.');
  await expect(editor.locator('h3')).toHaveCSS('text-align', 'center');
});

test('AI edits stay reviewable, use the existing editor transaction, and can be undone', async ({ page }) => {
  const entry = await note(page, '<p>Improve this sentence.</p>');
  let requestBody;
  await page.route('**/api/documents/*/ai', async (route) => {
    requestBody = route.request().postDataJSON();
    expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        answer: '## Done\n\nI made **the sentence** more polished.\n\n- [ ] First\n- [x] Second',
        revision: entry.revision,
        usage: { remainingRequests: 4, dailyRequestLimit: 5, resetsAt: new Date(Date.now() + 3600000).toISOString() },
        changes: [{
          anchor: 'Improve this sentence.',
          replacement: 'Please refine this sentence.',
          summary: 'A more natural phrasing',
        }],
      }),
    });
  });

  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Rewrite this sentence more naturally.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('#ai-assistant-messages')).toContainText('I made the sentence more polished.');
  await expect(page.locator('.ai-message-body h2')).toHaveText('Done');
  await expect(page.locator('.ai-message-body strong')).toHaveText('the sentence');
  const chatTaskList = page.locator('.ai-message-body ul.ai-markdown-task-list');
  await expect(chatTaskList.locator('li')).toHaveCount(2);
  expect(await chatTaskList.locator('li').first().evaluate((item) => getComputedStyle(item).display)).toBe('flex');
  await expect(page.locator('#ai-assistant-usage')).toContainText('4 of 5 daily AI requests remaining');
  expect(requestBody.conversation).toEqual([]);
  await expect(page.locator('#content-input')).toContainText('Improve this sentence.');
  await page.locator('#ai-assistant-close').click();
  await page.locator('#ai-assistant-button').click();
  await expect(page.locator('.ai-review-card')).toBeVisible();
  await page.locator('.ai-review-controls button').filter({ hasText: 'Accept' }).click();
  await expect(page.locator('#content-input')).toContainText('Please refine this sentence.');
  await saved(page);
  await page.locator('.tiptap-content p').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#content-input')).toContainText('Improve this sentence.');
});

test('AI automatically titles an untitled document once without replacing a later title', async ({ page }) => {
  const entry = await note(page, '<p>A relaxed weekend itinerary with a walk and a picnic.</p>', 'Untitled');
  let requestCount = 0;
  await page.route('**/api/documents/*/ai', async (route) => {
    requestCount += 1;
    const requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        answer: `AI response ${requestCount}.`,
        suggestedTitle: requestCount === 1 ? 'A Relaxed Weekend Plan' : 'An Unwanted Replacement',
        revision: requestBody.revision,
      }),
    });
  });

  const title = page.getByRole('textbox', { name: 'Document title', exact: true });
  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Suggest a title for this note.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(title).toHaveValue('A Relaxed Weekend Plan');
  await saved(page);
  expect((await (await page.request.get(`/api/documents/${entry.id}`)).json()).title).toBe('A Relaxed Weekend Plan');

  await page.locator('#ai-assistant-input').fill('Give me one more idea.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('#ai-assistant-messages')).toContainText('AI response 2.');
  await expect(title).toHaveValue('A Relaxed Weekend Plan');
});

test('structured inline edits preserve text outside the selected range', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await note(page, '<p>Before Middle after.</p>');
  const paragraph = page.locator('.tiptap-content p');
  await paragraph.click();
  await page.keyboard.press('Home');
  for (let index = 0; index < 7; index += 1) {
    await page.keyboard.press('ArrowRight');
  }
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press('Shift+ArrowRight');
  }
  await page.route('**/api/documents/*/ai', async (route) => {
    await route.fulfill({ json: {
      changes: [{
        anchor: 'Middle',
        replacement: '## **Revised**\n\nA second block.',
        summary: 'Turn the selection into blocks',
      }],
    } });
  });

  await page.locator('#formatting-toolbar').getByRole('button', { name: 'Improve', exact: true }).click();
  const review = page.locator('.ai-inline-review');
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.locator('.tiptap-content')).toContainText('Before');
  await expect(page.locator('.tiptap-content h2 strong')).toHaveText('Revised');
  await expect(page.locator('.tiptap-content')).toContainText('A second block.');
  await expect(page.locator('.tiptap-content')).toContainText('after.');
  await expect(page.locator('.tiptap-content')).not.toContainText('Middle');
  await saved(page);
});

test('AI structural edits create one native checklist and report converted item count', async ({ page }) => {
  await note(page, '<p>One<br>Two<br>Three</p>');
  const paragraph = page.locator('.tiptap-content p');
  let requestBody;
  await page.route('**/api/documents/*/ai', async (route) => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({ json: {
      changes: [{
        kind: 'structure',
        anchor: 'One\nTwo\nThree',
        replacement: '- [ ] One\n- [x] Two\n- [ ] Three',
        summary: 'Align the checklist items',
      }],
    } });
  });

  await paragraph.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.locator('#formatting-toolbar').getByRole('button', { name: 'Improve', exact: true }).click();
  const review = page.locator('.ai-inline-review');
  await expect(review).toBeVisible();
  await expect(page.locator('.ai-review-kind')).toHaveText('Structural formatting');
  const structure = JSON.parse(requestBody.selectedStructure);
  expect(structure.document.type).toBe('doc');
  expect(structure.document.content[0].type).toBe('paragraph');
  expect(structure.document.content[0].content[0].text).toBe('One');
  expect(requestBody.selectedStructure.length).toBeLessThan(24000);
  await expect(review.locator('.ai-structure-preview input[type="checkbox"]')).toHaveCount(3);
  await review.getByRole('button', { name: 'Accept', exact: true }).click();

  const lists = page.locator('.tiptap-content ul[data-type="taskList"]');
  await expect(lists).toHaveCount(1);
  await expect(lists.locator('li')).toHaveCount(3);
  await expect(lists.locator('input[type="checkbox"]').nth(1)).toBeChecked();
  await expect(page.locator('#ai-edit-status')).toContainText('Converted 3 items into a checklist.');
});

test('AI checklist action converts selected paragraphs without an AI request', async ({ page }) => {
  await note(page, '<p>First item</p><p>Second item</p><p>Third item</p>');
  let aiRequests = 0;
  await page.route('**/api/documents/*/ai', async (route) => {
    aiRequests += 1;
    await route.fulfill({ json: {} });
  });
  const editor = page.locator('.tiptap-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.locator('#formatting-toolbar').getByRole('button', { name: 'Ask AI', exact: true }).click();
  const checklistAction = page.getByRole('button', { name: 'Make checklist', exact: true });
  await expect(checklistAction).toBeVisible();
  await checklistAction.click();

  const lists = editor.locator('ul[data-type="taskList"]');
  await expect(lists).toHaveCount(1);
  await expect(lists.locator('li')).toHaveCount(3);
  await expect(page.locator('#ai-edit-status')).toHaveText('Converted 3 items into a checklist.');
  expect(aiRequests).toBe(0);
});

test('AI operations use stable block targets, apply as one undoable transaction, and validate atomically', async ({ page }) => {
  await note(page, '<p>Important note.</p>');
  await page.route('**/api/documents/*/ai', async (route) => {
    const request = route.request().postDataJSON();
    const structure = JSON.parse(request.structure);
    const blockId = structure.document.content[0].attrs.blockId;
    if (request.instruction.includes('invalid heading')) {
      await route.fulfill({ json: {
        operations: [
          {
            action: 'set_mark',
            target: { kind: 'block', blockId, anchor: 'Important' },
            attributes: { bold: true },
            summary: 'Bold the important word',
          },
          {
            action: 'set_heading',
            target: { kind: 'block', blockId },
            attributes: { level: 9 },
            summary: 'Set an invalid heading level',
          },
        ],
      } });
      return;
    }
    await route.fulfill({ json: {
      answer: 'I prepared two formatting operations.',
      operations: [
        {
          action: 'set_mark',
          target: { kind: 'block', blockId, anchor: 'Important' },
          attributes: { bold: true, color: '#2563eb', highlight: true },
          summary: 'Emphasize the important word',
        },
        {
          action: 'set_alignment',
          target: { kind: 'block', blockId },
          attributes: { alignment: 'center' },
          summary: 'Center the paragraph',
        },
      ],
    } });
  });
  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Highlight and center the important word.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-operation-review-card')).toHaveCount(2);
  await page.locator('#ai-assistant-proposals').getByRole('button', { name: 'Accept all' }).click();
  const paragraph = page.locator('.tiptap-content p');
  await expect(paragraph.locator('strong')).toHaveText('Important');
  await expect(paragraph).toHaveCSS('text-align', 'center');
  await expect(paragraph.locator('strong')).toHaveCSS('color', 'rgb(37, 99, 235)');
  await expect(page.locator('.ai-inline-undo')).toBeVisible();
  await page.locator('.ai-inline-undo').click();
  await expect(paragraph).toHaveText('Important note.');
  await expect(paragraph).not.toHaveCSS('text-align', 'center');

  await page.locator('#ai-assistant-input').fill('Apply a valid mark and an invalid heading.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-operation-review-card')).toHaveCount(2);
  await page.locator('#ai-assistant-proposals').getByRole('button', { name: 'Accept all' }).click();
  await expect(page.locator('#toast')).toContainText('No changes were applied');
  await expect(paragraph).toHaveText('Important note.');
  await expect(paragraph.locator('strong')).toHaveCount(0);
});

test('AI operations cannot change a block outside the requested selection', async ({ page }) => {
  await note(page, '<p>Selected sentence.</p><p>Keep this paragraph.</p>');
  await page.route('**/api/documents/*/ai', async (route) => {
    const { structure, scope } = route.request().postDataJSON();
    const context = JSON.parse(structure);
    expect(scope).toBe('selected');
    expect(context.selection.range.to).toBeGreaterThan(context.selection.range.from);
    const outside = context.document.content[1].attrs.blockId;
    await route.fulfill({ json: { operations: [
      { action: 'set_mark', target: { kind: 'selection' }, attributes: { bold: true } },
      { action: 'delete_block', target: { kind: 'block', blockId: outside }, attributes: {} },
    ] } });
  });

  const paragraphs = page.locator('.tiptap-content p');
  await paragraphs.first().evaluate(paragraph => {
    paragraph.closest('[contenteditable]').focus();
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.locator('[data-ai-ask]').click();
  await page.getByLabel('Include document context').check();
  await page.locator('#ai-assistant-input').fill('Bold this sentence.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-operation-review-card')).toHaveCount(2);
  await expect(page.locator('.ai-operation-review-card').last()).toContainText('Keep this paragraph.');
  await page.locator('#ai-assistant-proposals').getByRole('button', { name: 'Accept all' }).click();
  await expect(page.locator('#toast')).toContainText('outside your selection');
  await expect(paragraphs).toHaveText(['Selected sentence.', 'Keep this paragraph.']);
  await expect(paragraphs.locator('strong')).toHaveCount(0);
});

test('AI operations keep sequential cursor insertions in order and respect plain text format', async ({ page }) => {
  await note(page, '<p>Opening.</p>');
  await page.route('**/api/documents/*/ai', async (route) => {
    const request = route.request().postDataJSON();
    const context = JSON.parse(request.structure);
    expect(context.cursor.activeBlockId).toBe(context.document.content[0].attrs.blockId);
    expect(context.revision).toBe(request.revision);
    await route.fulfill({ json: { operations: [
      { action: 'insert_content', target: { kind: 'cursor' }, attributes: {}, content: ' **literal**', format: 'text' },
      { action: 'insert_content', target: { kind: 'cursor' }, attributes: {}, content: ' then this', format: 'text' },
    ] } });
  });

  const editor = page.locator('.tiptap-content');
  await editor.locator('p').click();
  await editor.press('End');
  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Insert two pieces of literal text.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-operation-review-card')).toHaveCount(2);
  await page.locator('#ai-assistant-proposals').getByRole('button', { name: 'Accept all' }).click();
  await expect(editor.locator('p')).toContainText('Opening. **literal** then this');
  await expect(editor.locator('strong')).toHaveCount(0);
});

test('AI table operations create and update native Tiptap tables', async ({ page }) => {
  await note(page, '<p>Quarterly work.</p>');
  let requestNumber = 0;
  await page.route('**/api/documents/*/ai', async (route) => {
    const request = route.request().postDataJSON();
    const structure = JSON.parse(request.structure);
    requestNumber += 1;
    if (requestNumber === 1) {
      await route.fulfill({ json: {
        operations: [{
          action: 'create_table',
          target: { kind: 'document_end' },
          attributes: {
            rows: 2,
            columns: 2,
            headerRow: true,
            cells: [['Task', 'Status'], ['Deploy', 'Ready']],
          },
          summary: 'Create a task status table',
        }],
      } });
      return;
    }
    const table = structure.document.content.find((node) => node.type === 'table');
    await route.fulfill({ json: {
      operations: [
        {
          action: 'update_table_cell',
          target: { kind: 'block', blockId: table.attrs.blockId },
          attributes: { row: 0, column: 0 },
          content: 'Work item',
          summary: 'Rename the first column',
        },
        {
          action: 'add_table_row',
          target: { kind: 'block', blockId: table.attrs.blockId },
          attributes: { index: 2 },
          summary: 'Add a row',
        },
        {
          action: 'add_table_column',
          target: { kind: 'block', blockId: table.attrs.blockId },
          attributes: { index: 2 },
          summary: 'Add a column',
        },
      ],
    } });
  });

  await page.locator('#ai-assistant-button').click();
  await page.locator('#ai-assistant-input').fill('Create a task status table.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-operation-review-card')).toHaveCount(1);
  await expect(page.locator('.ai-operation-review-card .ai-structure-preview th').first()).toHaveText('Task');
  await expect(page.locator('.tiptap-content table')).toHaveCount(0);
  await page.locator('#ai-assistant-proposals').getByRole('button', { name: 'Accept all' }).click();
  const table = page.locator('.tiptap-content table');
  await expect(table).toHaveCount(1);
  await expect(table.locator('tr')).toHaveCount(2);
  await expect(table.locator('th').first()).toHaveText('Task');

  await page.locator('#ai-assistant-input').fill('Rename the first column, then add a row and column.');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-operation-review-card')).toHaveCount(3);
  await page.locator('#ai-assistant-proposals').getByRole('button', { name: 'Accept all' }).click();
  await expect(table.locator('tr')).toHaveCount(3);
  await expect(table.locator('tr').first().locator('th').first()).toHaveText('Work item');
  await expect(table.locator('tr').first().locator('th')).toHaveCount(3);
  await expect(table.locator('tr').last().locator('td, th')).toHaveCount(3);
  await saved(page);
});

test('selection actions review edits inline and undo keeps earlier typing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const entry = await note(page, '<p><strong>Draft copy.</strong></p>');
  const paragraph = page.locator('.tiptap-content p');
  const editor = page.getByRole('textbox', { name: 'Document body', exact: true });
  const toolbar = page.locator('#formatting-toolbar');
  const requests = [];
  await page.route('**/api/documents/*/ai', async (route) => {
    const request = route.request().postDataJSON();
    requests.push(request);
    await route.fulfill({ json: {
      changes: [{ anchor: request.selectedText, replacement: 'Clear copy.', summary: 'Clarify the wording' }],
    } });
  });

  await paragraph.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Typed.');
  await page.keyboard.press('ControlOrMeta+a');
  await toolbar.getByRole('button', { name: 'Improve', exact: true }).click();
  const review = paragraph.locator('.ai-inline-review');
  await expect(review.locator('.ai-inline-replacement')).toHaveText('Clear copy.');
  await expect(paragraph.locator('.ai-inline-original')).toHaveText('Draft copy. Typed.');
  await expect(page.locator('#ai-assistant-panel')).toBeHidden();
  expect(requests[0]).toMatchObject({ scope: 'selected', selectedText: 'Draft copy. Typed.', conversation: [] });
  expect(requests[0].instruction).toContain('Improve');
  const beforeAccept = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(beforeAccept.content).toContain('Draft copy. Typed.');
  expect(beforeAccept.content).not.toContain('Clear copy.');
  await review.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(paragraph.locator('strong')).toContainText('Clear copy.');
  await expect(review).toHaveCount(0);
  await saved(page);
  const afterAccept = await (await page.request.get(`/api/documents/${entry.id}`)).json();
  expect(afterAccept.content).toBe('<p><strong>Clear copy.</strong></p>');
  await paragraph.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(paragraph).toHaveText('Draft copy. Typed.');
  await expect(editor).toBeFocused();

  await paragraph.click();
  await page.keyboard.press('ControlOrMeta+a');
  await toolbar.getByRole('combobox', { name: 'Change tone' }).selectOption('friendly');
  await expect(review).toBeVisible();
  expect(requests[1].instruction).toContain('friendly tone');
  await review.getByRole('button', { name: 'Reject' }).click();
  await expect(paragraph).toHaveText('Draft copy. Typed.');
  await expect(editor).toBeFocused();

  await paragraph.click();
  await page.keyboard.press('ControlOrMeta+a');
  await toolbar.getByRole('button', { name: 'Shorten', exact: true }).click();
  await expect(review).toBeVisible();
  expect(requests[2].instruction).toContain('Shorten');
  await review.getByRole('button', { name: 'Reject' }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(paragraph).toHaveText('Draft copy.');
});

test('inline proposals track separate blocks and expire when the target changes', async ({ page }) => {
  await note(page, '<p>First draft.</p><p>Second draft.</p>');
  const paragraphs = page.locator('.tiptap-content p');
  await page.route('**/api/documents/*/ai', async (route) => {
    await route.fulfill({ json: {
      changes: [
        { anchor: 'First draft.', replacement: 'First revision, with a longer edit.' },
        { anchor: 'Second draft.', replacement: 'Second revision.' },
      ],
    } });
  });
  await paragraphs.first().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Improve', exact: true }).click();
  await expect(page.locator('.ai-inline-review')).toHaveCount(2);
  await paragraphs.first().getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(paragraphs.last().locator('.ai-inline-review')).toBeVisible();
  await expect(paragraphs.last().locator('.ai-inline-original')).toHaveText('Second draft.');

  await paragraphs.last().locator('.ai-inline-original').click();
  await page.keyboard.type('x');
  await expect(page.locator('.ai-inline-review')).toHaveCount(0);
  await expect(paragraphs.last()).toContainText('x');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(paragraphs.first()).toHaveText('First revision, with a longer edit.');
  await expect(paragraphs.last()).toHaveText('Second draft.');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(paragraphs.first()).toHaveText('First draft.');
});

test('@bot opens the assistant with the instruction removed from the document', async ({ page }) => {
  await note(page, '<p>Draft paragraph.</p>');
  const paragraph = page.locator('.tiptap-content p');
  await paragraph.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @bot make this more concise');
  await expect(page.locator('#ai-assistant-panel')).toBeVisible();
  await expect(page.locator('#ai-assistant-input')).toHaveValue('make this more concise');
  await expect(paragraph).toHaveText('Draft paragraph.');
  await expect(page.locator('#ai-assistant-context')).toContainText('current paragraph');
});

test('@bot can propose insertion at an empty writing cursor', async ({ page }) => {
  await note(page, '<p></p>');
  await page.route('**/api/documents/*/ai', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        answer: 'Here is an opening you can review.',
        revision: route.request().postDataJSON().revision,
        changes: [{ anchor: '', replacement: 'A thoughtful opening.', summary: 'Start the document' }],
      }),
    });
  });
  await page.locator('.tiptap-content p').click();
  await page.keyboard.type('@bot write a useful introduction');
  await expect(page.locator('#ai-assistant-panel')).toBeVisible();
  await expect(page.locator('#ai-assistant-context')).toContainText('cursor');
  await page.locator('#ai-assistant-input').press('Enter');
  await expect(page.locator('.ai-review-card')).toContainText('A thoughtful opening.');
  await page.locator('.ai-review-controls button').filter({ hasText: 'Accept' }).click();
  await expect(page.locator('.tiptap-content')).toContainText('A thoughtful opening.');
});

test('toolbar follows the actual workspace, wide mode expands, and focus restores sidebar state', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1100 });
  await note(page, '<h2>An outline heading</h2><p>Some writing.</p>');
  await expect(page.locator('#document-outline-pane')).toBeHidden();
  const dock = page.locator('#editor-dock');
  async function centered() {
    await expect.poll(async () => {
      const d = await dock.boundingBox();
      const w = await page.locator('.workspace').boundingBox();
      return Math.abs(d.x + d.width / 2 - w.x - w.width / 2);
    }).toBeLessThan(2);
    const dockBounds = await dock.boundingBox();
    const workspaceBounds = await page.locator('.workspace').boundingBox();
    expect(dockBounds.x).toBeGreaterThanOrEqual(workspaceBounds.x);
    expect(dockBounds.x + dockBounds.width).toBeLessThanOrEqual(workspaceBounds.x + workspaceBounds.width);
  }
  await centered();
  const normal = (await page.locator('#editor').boundingBox()).width;
  await page.locator('#wide-page-toggle').click();
  await expect.poll(async () => (await page.locator('#editor').boundingBox()).width).toBeGreaterThan(normal + 80);
  await openNavigation(page);
  await writingTools(page).getByRole('button', { name: /^Text style/ }).click();
  await page.locator('#sidebar-resize-handle').focus();
  await page.keyboard.press('End');
  await centered();
  await expect(page.locator('#editor-command-menu')).toBeVisible();
  const menu = await page.locator('#editor-command-menu').boundingBox();
  const workspace = await page.locator('.workspace').boundingBox();
  expect(menu.x).toBeGreaterThanOrEqual(workspace.x);
  expect(menu.x + menu.width).toBeLessThanOrEqual(workspace.x + workspace.width);
  await page.keyboard.press('Control+Backslash');
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-compact/);
  await centered();
  await page.locator('#focus-toggle').click();
  await centered();
  await expect(page.locator('#document-outline-pane')).toBeHidden();
  await page.locator('#focus-toggle').click();
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-compact/);
  await centered();
  await page.locator('.app-shell').evaluate((shell) => shell.style.setProperty('--outline-width', '1400px'));
  await expect.poll(async () => (await page.locator('.workspace').boundingBox()).width).toBeLessThan(400);
  await centered();
});

test('mobile viewport changes, drawers and dialogs keep floating controls clear of writing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await note(page, '<p>Writing on a phone.</p>');
  const dock = page.locator('#editor-dock');
  await expect(page.locator('#sidebar-toggle')).toBeHidden();
  await page.locator('#search-toggle').click();
  await expect(dock).toBeHidden();
  await page.locator('#sidebar-close').click();
  await expect(dock).toBeVisible();
  await insert(page, 'Image');
  await expect(dock).toBeHidden();
  await page.getByRole('button', { name: 'Cancel insertion', exact: true }).click();
  await page.evaluate(() => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: { width: 390, height: 400, offsetTop: 0, offsetLeft: 0 } });
    window.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => { const d = await dock.boundingBox(); return d.y + d.height; }).toBeLessThanOrEqual(382);
  await expect(page.locator('#editor')).toHaveCSS('padding-bottom', '588px');
  await page.locator('.tiptap-content').fill('/');
  const menu = page.locator('#slash-command-menu');
  await expect(menu).toBeVisible();
  const bounds = await menu.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(400);
  const dockBounds = await dock.boundingBox();
  expect(dockBounds.x).toBeGreaterThanOrEqual(0);
  expect(dockBounds.x + dockBounds.width).toBeLessThanOrEqual(390);
  const dockOverflow = await dock.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(dockOverflow).toBeTruthy();
});

test('writing dock stays above the footer at the end of a long note', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await note(page, `<p>${'Long notes need room below the final line. '.repeat(500)}</p>`);
  const status = page.locator('.editor-status');
  const dock = page.locator('#editor-dock');
  await status.scrollIntoViewIfNeeded();
  const statusBounds = await status.boundingBox();
  const dockBounds = await dock.boundingBox();
  expect(statusBounds.y + statusBounds.height).toBeLessThanOrEqual(dockBounds.y - 8);
});

test('footer counts disclose writing statistics and the last-edited date opens version history', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await note(page, '<p>One two three.</p>');
  const stats = page.getByRole('button', { name: '3 words 14 characters', exact: true });
  const panel = page.getByRole('region', { name: 'Writing statistics', includeHidden: true });
  await expect(stats).toHaveAttribute('aria-expanded', 'false');
  await stats.press('Enter');
  await expect(stats).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Under 1 min', { exact: true })).toBeVisible();
  await expect(panel.getByText('12', { exact: true })).toBeVisible();
  const { x, width } = await panel.boundingBox();
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(320);
  await stats.press('Escape');
  await expect(panel).toBeHidden();
  await expect(stats).toBeFocused();

  await page.locator('#character-count').click();
  await expect(panel).toBeVisible();
  await page.getByRole('textbox', { name: 'Document title', exact: true }).click();
  await expect(panel).toBeHidden();

  const editor = page.getByRole('textbox', { name: 'Document body', exact: true });
  await editor.fill('word '.repeat(400).trim());
  await page.getByRole('button', { name: /^400 words / }).click();
  await expect(panel.getByText('2 min', { exact: true })).toBeVisible();
  await expect(panel.getByText('1600', { exact: true })).toBeVisible();

  const historyButton = page.getByRole('button', { name: /^Last edited / });
  await historyButton.press('Enter');
  const history = page.getByRole('dialog', { name: 'Version history', exact: true });
  await expect(history).toBeVisible();
  await expect(history.locator('#version-preview')).toContainText('word '.repeat(20).trim());
  await history.getByRole('button', { name: 'Close version history', exact: true }).click();
  await expect(history).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(historyButton).toBeFocused();
});

test('focus mode keeps unsynced-save messages and recovery controls visible on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await note(page);
  await page.locator('#focus-toggle').click();
  await page.route('**/api/documents/*', route => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.locator('.tiptap-content').fill('An offline edit.');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'local');
  await expect(page.locator('#save-status')).toBeInViewport();
  await expect(page.locator('#retry-sync')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Back to workspace', exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('loaded body images fit a narrow document and remain selectable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.route('https://images.example.test/wide.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800"><rect width="1600" height="800" fill="#808080"/></svg>' }));
  await note(page, '<p>Before an image.</p><img src="https://images.example.test/wide.svg" alt="A wide sketch"><p>After an image.</p>');
  const image = page.getByRole('img', { name: 'A wide sketch', exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(1600);
  const box = await image.boundingBox();
  const documentBox = await page.locator('.tiptap-content').boundingBox();
  expect(box.width).toBeLessThanOrEqual(documentBox.width);
  expect(Math.abs(box.width / box.height - 2)).toBeLessThan(0.02);
  await image.click();
  await expect(page.locator('.editor-image')).toHaveClass(/ProseMirror-selectednode/);
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.tiptap-content')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('table resizing, navigation, column actions and whole-table movement preserve cells', async ({ page }) => {
  const entry = await note(page, '<p>Above the table.</p><table><tbody><tr><td><p>One</p></td><td><p>Two</p></td></tr><tr><td><p>Three</p></td><td><p>Four</p></td></tr></tbody></table><p>Below the table.</p>');
  const editor = page.locator('.tiptap-content');
  const cell = editor.locator('td').first();
  await cell.locator('p').click();
  const before = await cell.boundingBox();
  await page.mouse.move(before.x + before.width - 2, before.y + before.height / 2);
  await expect(editor).toHaveClass(/resize-cursor/);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 58, before.y + before.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await cell.boundingBox()).width).toBeGreaterThan(before.width + 35);
  await cell.locator('p').click();
  await editor.press('Tab');
  expect(await page.evaluate(() => window.getSelection().anchorNode.parentElement.closest('td').cellIndex)).toBe(1);
  await page.getByRole('button', { name: 'Table actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Insert column after', exact: true }).click();
  await expect(editor.locator('tr').first().locator('td')).toHaveCount(3);
  await cell.locator('p').click();
  await editor.press('Alt+ArrowUp');
  await expect(editor.locator(':scope > :first-child')).toHaveClass('tableWrapper');
  await editor.press('ControlOrMeta+z');
  await expect(editor.locator(':scope > p').first()).toHaveText('Above the table.');
  await expect(editor.locator('td').first()).toHaveText('One');
  await expect(editor.locator('td').nth(4)).toHaveText('Four');
  await cell.locator('p').click();
  await editor.press('ControlOrMeta+Enter');
  await page.keyboard.insertText('A paragraph after the table.');
  await expect(editor.locator('.tableWrapper + p')).toHaveText('A paragraph after the table.');
  await saved(page);
  expect((await (await page.request.get(`/api/documents/${entry.id}`)).json()).content).toContain('colwidth=');
});

test('writing preferences persist without replacing the active editor or its undo history', async ({ page }) => {
  await note(page, '<p>Keep writing.</p>');
  await openNavigation(page);
  await page.locator('#guest-signup').click();
  await page.locator('#account-name-input').fill('Writing preferences tester');
  await page.locator('#account-email-input').fill(`writing-${Date.now()}@example.test`);
  await page.locator('#account-password-input').fill('BrowserTestPass123!');
  await page.locator('#account-submit').click();
  await expect(page.locator('#account-dialog')).not.toBeVisible();
  const editor = page.locator('#editor .tiptap-content');
  await editor.fill('One continuous thought');
  await editor.evaluate(el => { window.originalWritingEditor = el; });
  await saved(page);
  await openNavigation(page);
  await page.locator('#account-menu-trigger').click();
  await page.locator('#account-settings').click();
  await page.getByRole('combobox', { name: 'Font', exact: true }).selectOption('serif');
  await page.getByLabel('Font size', { exact: true }).fill('22');
  await page.getByLabel('Line height', { exact: true }).fill('1.9');
  await page.getByRole('button', { name: 'Save writing preferences', exact: true }).click();
  await expect(page.locator('#preferences-status')).toHaveText('Settings saved');
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS('font-size', '22px');
  await expect(editor).toHaveCSS('line-height', '41.8px');
  expect(await editor.evaluate(el => el === window.originalWritingEditor)).toBe(true);
  await editor.pressSequentially(' continues.');
  await expect(editor).toHaveText('One continuous thought continues.');
  await saved(page);
  await editor.press('ControlOrMeta+z');
  await expect(editor).toHaveText('One continuous thought');
  await saved(page);
  await page.reload();
  await page.locator('#home-recent .home-document-open').click();
  await expect(editor).toHaveCSS('font-size', '22px');
  await expect(editor).toHaveCSS('line-height', '41.8px');
  await expect(editor).toHaveText('One continuous thought');
});

test('block menus and selected-text formatting work from the keyboard', async ({ page }) => {
  await note(page, '<p></p>');
  const editor = page.locator('.tiptap-content');
  await editor.fill('Keyboard writing');
  const style = writingTools(page).getByRole('button', { name: /^Text style/ });
  await style.focus();
  await style.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(editor.locator('h1')).toHaveText('Keyboard writing');
  await editor.press('ControlOrMeta+a');
  const bold = page.getByRole('toolbar', { name: 'Text formatting', exact: true }).getByRole('button', { name: 'Bold', exact: true });
  await bold.focus();
  await bold.press('Enter');
  await expect(editor.locator('h1 strong')).toHaveText('Keyboard writing');
  await page.locator('#focus-toggle').click();
  await style.focus();
  await style.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.locator('#editor-command-menu')).toBeHidden();
  await expect(page.locator('.app-shell')).toHaveClass(/focus-mode/);
  await saved(page);
});

test.describe('touch block insertion', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test('slash commands and the bottom toolbar accept taps', async ({ page }) => {
    await note(page, '<p></p>');
    const editor = page.locator('.tiptap-content');
    await editor.fill('/todo');
    await page.getByRole('option', { name: 'Checklist', exact: true }).tap();
    await expect(editor.locator('[data-type="taskList"]')).toBeVisible();
    await writingTools(page).getByRole('button', { name: 'Lists', exact: true }).tap();
    const checklist = page.getByRole('menuitemcheckbox', { name: 'Checklist', exact: true });
    await expect(checklist).toHaveAttribute('aria-checked', 'true');
    await checklist.tap();
    await expect(editor.locator('[data-type="taskList"]')).toHaveCount(0);
    await writingTools(page).getByRole('button', { name: 'Insert', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'Dropdown', exact: true }).tap();
    await expect(editor.locator('summary')).toBeVisible();
    await editor.getByRole('button', { name: 'Collapse dropdown', exact: true }).tap();
    await expect(editor.getByRole('button', { name: 'Expand dropdown', exact: true })).toBeVisible();
    await saved(page);
  });
});

test('mouse dragging moves a whole dropdown and undo preserves its nested writing', async ({ page }) => {
  await note(page, '<p>Above the dropdown.</p><details open><summary>Move these notes</summary><div data-type="detailsContent"><p>Keep the whole block.</p></div></details><p>Below the dropdown.</p>');
  const editor = page.locator('.tiptap-content');
  await editor.locator('summary').hover();
  await expect(page.getByRole('button', { name: 'Move dropdown block', exact: true })).toBeVisible();
  await page.locator('#block-drag-button').dragTo(editor.locator(':scope > p').first(), { targetPosition: { x: 20, y: 1 } });
  await expect(editor.locator(':scope > :first-child')).toHaveAttribute('data-type', 'details');
  await editor.locator('summary').click();
  await editor.press('ControlOrMeta+z');
  await expect(editor.locator(':scope > p').first()).toHaveText('Above the dropdown.');
  await expect(editor.locator('[data-type="detailsContent"]')).toHaveText('Keep the whole block.');
  await saved(page);
});
