import { test, expect } from '@playwright/test';

let errors;
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://**/*', route => route.abort());
  await page.goto('/');
  await page.locator('#workspace-loading').waitFor({ state: 'hidden' });
  await page.evaluate(() => localStorage.setItem('orbitbot.onboarding.v1', 'complete'));
  await page.reload();
  await expect(page.locator('#welcome-state')).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));

async function note(page, title, content, extra = {}) {
  const csrf = await (await page.request.get('/api/auth/csrf')).json();
  const response = await page.request.post('/api/documents', {
    headers: { [csrf.headerName]: csrf.token }, data: { title, content, ...extra },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

test('workspace browser switches views and searches the full library', async ({ page }) => {
  for (let i = 0; i < 8; i++) await note(page, 'Page ' + i, i ? 'Notes' : 'The distant lighthouse');
  await page.reload();
  await expect(page.locator('#home-recent article')).toHaveCount(6);
  await page.locator('[data-collection=all]').click();
  await expect(page.locator('#home-all article')).toHaveCount(8);
  await page.locator('[data-view=list]').click();
  await expect(page.locator('#home-collections')).toHaveAttribute('data-layout', 'list');
  await page.getByRole('button', { name: 'Manage Page 0' }).click();
  await expect(page.locator('#space-actions')).toContainText('Move to');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#space-query').fill('lighthouse');
  await expect(page.locator('#space-finder mark')).toHaveText('lighthouse');
  await page.keyboard.press('Enter');
  await expect(page.locator('#title-input')).toHaveValue('Page 0');
  await page.reload();
  await expect(page.locator('#home-collections')).toHaveAttribute('data-layout', 'list');
});

test('projects, folders, templates and tabs retain the document hierarchy', async ({ page }) => {
  const create = async (label, name) => {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.locator('#creation-name').fill(name);
    await page.locator('#space-create [type=submit]').click();
    await expect(page.locator('#title-input')).toHaveValue(name);
  };
  await create('＋ Project', 'Atlas');
  await create('＋ Subfolder', 'Planning');
  await page.getByText('＋ Child note').click();
  await page.locator('#template-options').getByText('Meeting').click();
  await page.locator('#space-create [type=submit]').click();
  await expect(page.locator('#content-input h2').first()).toHaveText('Agenda');
  await expect(page.locator('.breadcrumb')).toContainText('Planning');
  await page.locator('.breadcrumb').getByText('Atlas').click();
  await expect(page.locator('#page-children')).toContainText('Planning');
  await page.locator('.page-strip').getByText('Meeting').click();
  await expect(page.locator('#title-input')).toHaveValue('Meeting');
  await page.getByLabel('Close tab Meeting').click();
  await expect(page.locator('#title-input')).toHaveValue('Planning');
  await page.reload();
  await page.locator('#project-panel').getByText(/Planning/).click();
  await expect(page.locator('#page-children')).toContainText('Meeting');
  await expect(page.locator('.page-strip')).toContainText('Atlas');
});

test('task board edits native checklists and jumps to the source without flattening marks', async ({ page }) => {
  await note(page, 'Sprint', '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Ship <strong>tomorrow</strong></p></li></ul>');
  await page.reload();
  await page.locator('#my-tasks').click();
  const due = page.getByLabel('Due date for Ship tomorrow');
  const priority = page.getByLabel('Priority for Ship tomorrow');
  const filter = label => page.locator('#task-board').getByText(label, { exact:true }).click();
  await due.fill('2020-12-15');
  await priority.selectOption('High');
  await filter('Overdue');
  await page.getByLabel('Complete Ship tomorrow').click();
  await expect(page.locator('.task-row')).toHaveCount(0);
  await filter('Done');
  await page.locator('.task-row button').click();
  await expect(page.locator('#content-input strong')).toHaveText('tomorrow');
  await expect(page.locator('#content-input input[type=checkbox]')).toBeChecked();
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await page.locator('#my-tasks').click();
  await filter('Done');
  await expect(priority).toHaveValue('High');
  await expect(due).toHaveValue('2020-12-15');
});

test('capture, note links and backlinks keep the original draft', async ({ page }) => {
  const target = await note(page, 'Research', 'Reading list');
  await note(page, 'Start', 'Draft');
  await page.reload();
  await page.locator('#home-recent .home-document-open').filter({ hasText: 'Start' }).click();
  const body = page.locator('#content-input .tiptap');
  await body.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' See [[Research]]');
  await expect(body.locator('a')).toHaveAttribute('href', '#note-' + target.id);
  await page.keyboard.press('Alt+n');
  await page.locator('#quick-capture textarea').fill('New idea <b>literal</b>');
  await page.locator('#quick-capture [type=submit]').click();
  await expect(page.locator('#quick-capture')).toBeHidden();
  await expect(page.locator('#title-input')).toHaveValue('Start');
  await body.locator('a').click();
  await expect(page.locator('#title-input')).toHaveValue('Research');
  await page.locator('#backlinks').click();
  await page.locator('#note-picker button').filter({hasText:'Start'}).click();
  await expect(body.locator('a')).toHaveText('Research');
  await page.reload();
  await expect(page.locator('#home-recent')).toContainText('New idea <b>literal</b>');
});

test('split view saves two notes independently and stacks on a phone', async ({ page }) => {
  await note(page, 'One', 'First');
  await note(page, 'Two', 'Second');
  await page.reload();
  await page.locator('#home-recent .home-document-open').filter({ hasText: 'One' }).click();
  await page.locator('#split-open').click();
  await page.locator('#note-picker .space-results button').click();
  await expect(page.locator('#split-content .tiptap')).toContainText('Second');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('#split-page small')).toHaveText('Saved');
  await page.locator('#split-content .tiptap').fill('Modified second');
  await page.locator('#content-input .tiptap').fill('Modified first');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state','saved');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(() => page.evaluate(() => document.getElementById('split-page').getBoundingClientRect().top >= document.getElementById('editor').getBoundingClientRect().bottom - 1)).toBeTruthy();
  await page.locator('#close-split').click();
  await page.reload();
  await expect(page.locator('#home-recent')).toContainText('Modified first');
  await expect(page.locator('#home-recent')).toContainText('Modified second');
});

test('workspace AI suggests locally, sends only chosen IDs and opens a source', async ({ page }) => {
  const primary = await note(page, 'Launch brief', 'Delivery schedule');
  const other = await note(page, 'Launch plan', 'Delivery timeline');
  await note(page, 'Private', 'Secret phrase');
  await page.reload();
  const calls = [];
  await page.route('**/api/documents/*/ai', async route => {
    calls.push({ url:route.request().url(), body:route.request().postDataJSON() });
    if (calls.length === 1) return route.fulfill({status:503, json:{message:'Try again later'}});
    await route.fulfill({json:{answer:'Launch this Friday.', usage:{remainingRequests:5}, limitedContext:true}});
  });
  await page.locator('#ask-workspace').click();
  const modal = page.locator('#workspace-ai');
  const ask = modal.locator('[type=submit]');
  await expect(ask).toBeDisabled();
  await modal.getByLabel('Launch brief').click();
  await modal.locator('#suggested-sources button').filter({hasText:'Launch plan'}).click();
  await modal.getByText('Weekly report', {exact:true}).click();
  expect(calls).toHaveLength(0);
  await ask.click();
  await expect(ask).toHaveText('Retry');
  await ask.click();
  await expect(modal.locator('#answer-body')).toHaveText('Launch this Friday.');
  expect(calls).toHaveLength(2);
  expect(calls[1].url).toContain('/' + primary.id + '/ai');
  expect(calls[1].body.workspaceReferences).toEqual({[other.id]:other.revision});
  expect(calls[1].body.intent).toBe('reply');
  expect(JSON.stringify(calls)).not.toMatch(/Secret phrase|Private/);
  await modal.locator('#answer-sources').getByText('Launch plan').click();
  await expect(page.locator('#title-input')).toHaveValue('Launch plan');
});

test('workspace AI caps this week at four notes and stops a pending answer', async ({ page }) => {
  for (let i=0; i<5; i++) await note(page,'Review ' + i,'Next action');
  await page.reload();
  await page.setViewportSize({width:390,height:844});
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/api/documents/*/ai', async route => {
    await blocked;
    await route.fulfill({json:{answer:'Late answer'}}).catch(() => {});
  });
  await page.locator('#ask-workspace').click();
  await page.locator('#select-week').click();
  await expect(page.locator('#ai-library input:checked')).toHaveCount(4);
  await expect(page.locator('#ai-library input:disabled')).toHaveCount(1);
  await page.locator('#workspace-prompts').getByText('Unfinished work').click();
  const request = page.waitForRequest('**/api/documents/*/ai');
  await page.locator('#workspace-ai [type=submit]').click();
  await request;
  await page.locator('#stop-workspace-ai').click();
  release();
  await expect(page.locator('#workspace-ai [role=status]')).toContainText('Stopped');
  await expect(page.locator('#workspace-answer')).toBeHidden();
});
