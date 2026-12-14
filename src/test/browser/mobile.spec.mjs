import { test, expect } from '@playwright/test';

test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
test.beforeEach(async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => localStorage.setItem('orbitbot.onboarding.v1', 'complete'));
  await page.goto('/');
  await expect(page.locator('#welcome-state')).toBeVisible();
});

test('phone home opens creation, tasks, AI and navigation', async ({ page }) => {
  await page.locator('#phone-create').tap();
  await page.locator('#phone-sheet').getByText('Project').tap();
  await page.locator('#creation-name').fill('Research');
  await page.locator('#space-create [type=submit]').tap();
  await expect(page.locator('.phone-home-nav')).toBeHidden();
  await page.locator('#workspace-back').tap();
  await expect(page.locator('#home-collections')).toHaveAttribute('data-layout','list');
  for (const [target, dialog] of [['my-tasks','task-board'], ['ask-workspace','workspace-ai']]) {
    await page.locator('[data-phone="'+target+'"]').tap();
    await expect(page.locator('#'+dialog)).toBeVisible();
    await page.locator('#'+dialog+' [data-dismiss]').tap();
  }
  await page.locator('[data-phone=sidebar-toggle]').tap();
  await expect(page.locator('#sidebar-close')).toBeInViewport();
});

test('phone editor keeps note controls and assistant sizes accessible', async ({ page }) => {
  await page.locator('#welcome-create').tap();
  await page.locator('#phone-tabs').tap();
  await expect(page.locator('#phone-sheet')).toContainText('Close current tab');
  await page.locator('#phone-sheet [data-dismiss]').tap();
  await page.locator('#phone-actions').tap();
  await expect(page.locator('#phone-sheet')).toContainText('Switch note');
  await page.locator('#phone-sheet [data-dismiss]').tap();
  await page.locator('#ai-assistant-button').tap();
  const panel = page.locator('#ai-assistant-panel');
  await expect(panel).toHaveAttribute('data-size','half');
  await expect(page.locator('#ai-assistant-input')).toBeInViewport();
  await page.setViewportSize({width:320,height:590});
  await expect(page.locator('#ai-assistant-submit')).toBeInViewport({ratio:1});
  await page.locator('#phone-ai-min').tap();
  await expect(panel).toHaveAttribute('data-size','small');
  await page.locator('#phone-ai-grip').tap();
  await expect(panel).toHaveAttribute('data-size','full');
  await page.locator('#ai-assistant-input').fill('Check my draft');
  await expect(page.locator('#ai-assistant-submit')).toBeInViewport();
  await page.locator('#ai-assistant-close').tap();
  await expect(panel).toBeHidden();
});

test('mobile search remembers chosen queries and swipe actions can be undone', async ({ page }) => {
  await page.locator('#welcome-create').tap();
  await page.locator('#title-input').fill('Highlands');
  await page.locator('#workspace-back').tap();
  await page.locator('#space-search').tap();
  await page.locator('#space-query').fill('high');
  await page.locator('#phone-filters').getByText('Favorites').tap();
  await expect(page.locator('#space-finder')).toContainText('No matching');
  await page.locator('#phone-filters').getByText('All').tap();
  await page.locator('#space-finder .space-results button').tap();
  await page.locator('#workspace-back').tap();
  await page.locator('#space-search').tap();
  await expect(page.locator('#phone-recent')).toContainText('high');
  await page.locator('#space-finder [data-dismiss]').tap();
  const touch = await page.context().newCDPSession(page);
  const swipe = async dir => {
    const card = await page.locator('#home-recent article').boundingBox();
    for (const offset of [0, 35, 90]) {
      await touch.send('Input.dispatchTouchEvent', {type:offset ? 'touchMove' : 'touchStart',
        touchPoints:[{x:175+dir*offset,y:card.y+30}]});
    }
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const star = page.locator('#home-recent .home-document-favorite');
  await swipe(1);
  await expect(star).toHaveAttribute('aria-pressed','true');
  await page.locator('#phone-undo button').tap();
  await expect(star).toHaveAttribute('aria-pressed','false');
  await swipe(-1);
  await expect(star).toHaveCount(0);
  await page.locator('#phone-undo button').tap();
  await expect(star).toBeVisible();
});

test('offline launch provides a tab-local draft and requires explicit save on reconnect', async ({ page, context }) => {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await page.getByLabel('Offline draft').fill('On the train');
  await page.reload();
  await expect(page.getByLabel('Offline draft')).toHaveValue('On the train');
  await context.setOffline(false);
  await page.locator('#resume').tap();
  await expect(page.locator('#quick-capture textarea')).toHaveValue('On the train');
  await expect(page.locator('#home-summary')).toContainText('0 documents');
  await page.locator('#quick-capture [type=submit]').tap();
  await expect(page.locator('#home-recent')).toContainText('On the train');
  expect(await page.evaluate(() => sessionStorage.getItem('orbitbot.offlineCapture'))).toBeNull();
});

test('touch gestures move a block and resize the assistant', async ({ page }) => {
  await page.locator('#welcome-create').tap();
  const body = page.locator('#content-input .tiptap');
  await body.fill('First');
  await body.press('End');
  await body.press('Enter');
  await page.keyboard.type('Second');
  await body.locator('p').first().tap();
  const touch = await page.context().newCDPSession(page);
  const start = async selector => {
    const bounds = await page.locator(selector).boundingBox();
    const point = { x:bounds.x + bounds.width/2, y:bounds.y + bounds.height/2 };
    await touch.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[point]});
    return point;
  };
  const end = () => touch.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await start('#block-drag-button');
  await expect(page.locator('#phone-sheet')).toBeVisible();
  await end();
  await page.locator('#phone-sheet').getByText('Move down').tap();
  await expect(body.locator('p')).toHaveText(['Second','First']);
  await page.locator('#ai-assistant-button').tap();
  await expect(page.locator('#ai-assistant-panel')).toHaveAttribute('data-size','half');
  await page.locator('#phone-ai-grip').tap({ trial:true });
  const point = await start('#phone-ai-grip');
  await touch.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:point.x,y:point.y-250}]});
  await end();
  await expect(page.locator('#ai-assistant-panel')).toHaveAttribute('data-size','full');
});
