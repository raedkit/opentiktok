// With Node, Playwright and Google Chrome installed: node --test tests/channel-follow.test.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const lean = path.join(__dirname, '../app/src/main/assets/lean.js');
const author = { id: '123', secUid: 'creator-key', uniqueId: 'creator', nickname: 'Creator' };
const video = { id: '456', author, video: { playAddr: 'https://tiktok.test/video.mp4' } };
const pageData = scope =>
  `<script type="application/json" id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({ __DEFAULT_SCOPE__: scope })}</script>`;

async function openChannel(page, { relation = 0, signedIn = true, own = false, fallback = false, empty = false,
  profileUnavailable = false } = {}) {
  const context = { language: 'en', csrfToken: 'test-token', user: own ? { uid: author.id } : undefined };
  await page.addInitScript(() => {
    const attachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) {
      return attachShadow.call(this, this.id === 'falcon-lean' ? { mode: 'open' } : options);
    };
  });
  await page.addInitScript({ path: lean });
  await page.route('https://tiktok.test/**', route => {
    const url = new URL(route.request().url());
    const userInfo = { user: { ...author, relation } };
    switch (url.pathname) {
      case '/foryou':
        return route.fulfill({ contentType: 'text/html', body: `
          <!doctype html>
          ${pageData({ 'webapp.app-context': context, 'webapp.updated-items': [video] })}
          <script>fetch('/api/bootstrap/?aid=1988&user_is_login=${signedIn}');</script>` });
      case '/api/user/detail/':
        return route.fulfill({ json: fallback ? {} : { userInfo } });
      case '/@creator':
        if (profileUnavailable) return route.fulfill({ status: 403 });
        return route.fulfill({ contentType: 'text/html', body: pageData({ 'webapp.user-detail': { userInfo } }) });
      case '/api/post/item_list/':
        return route.fulfill({ json: { statusCode: 0, itemList: empty ? [] : [video], hasMore: false } });
      case '/video.mp4':
        return route.fulfill({ status: 204 });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto('https://tiktok.test/foryou');
  await page.locator('.rail').waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.locator('.profile').waitFor();
  if (!empty) await page.locator('.tile.focused').waitFor();
}

test('the creator follow button works with the TV remote', async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());

  await t.test('reads a mutual follow from the profile page and confirms each change with TikTok', async () => {
    const page = await browser.newPage();
    try {
      await openChannel(page, { relation: '3', fallback: true });
      let reject = false;
      let finishFirst;
      const firstReply = new Promise(resolve => { finishFirst = resolve; });
      const actions = [];
      await page.route('**/api/commit/follow/user/?*', async route => {
        const request = route.request();
        const params = new URL(request.url()).searchParams;
        const type = params.get('type');
        actions.push([request.method(), params.get('user_id'), params.get('sec_user_id'),
          type, params.get('action_type'), request.headers()['tt-csrf-token']]);
        if (actions.length === 1) await firstReply;
        return route.fulfill({ json: reject ? { status_code: 1 } : { status_code: 0, follow_status: Number(type) } });
      });

      const unfollow = page.getByRole('button', { name: 'Unfollow', exact: true });
      const follow = page.getByRole('button', { name: 'Follow', exact: true });
      await unfollow.waitFor();
      await page.keyboard.press('ArrowUp');
      await unfollow.and(page.locator('.focused')).waitFor();
      await page.keyboard.press('Enter');
      await unfollow.and(page.locator('[aria-busy="true"]')).waitFor();
      await page.keyboard.press('Enter');
      finishFirst();
      await follow.and(page.locator('.focused')).waitFor();

      reject = true;
      await page.keyboard.press('Enter');
      await page.locator('.toast.show').getByText("Couldn't update the follow status. Try again.").waitFor();
      assert.equal(await follow.textContent(), 'Follow');

      reject = false;
      await page.keyboard.press('Enter');
      await unfollow.waitFor();
      assert.deepEqual(actions, [
        ['POST', '123', 'creator-key', '0', '0', 'test-token'],
        ['POST', '123', 'creator-key', '1', '1', 'test-token'],
        ['POST', '123', 'creator-key', '1', '1', 'test-token'],
      ]);

      await page.keyboard.press('ArrowDown');
      await page.locator('.tile.focused').waitFor();
      await page.keyboard.press('Enter');
      await page.locator('.profile').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.falconLean.back()), true);
      await unfollow.waitFor();
      await page.locator('.tile.focused').waitFor();
    } finally {
      await page.close();
    }
  });

  await t.test('a guest can reach Follow on an empty profile and sees how to sign in', async () => {
    const page = await browser.newPage();
    try {
      await openChannel(page, { signedIn: false, empty: true });
      await page.getByRole('button', { name: 'Follow', exact: true }).and(page.locator('.focused')).waitFor();
      await page.keyboard.press('Enter');
      await page.getByText('Press Menu to sign in to follow creators.', { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  });

  await t.test('missing follow status leaves both actions on the creator profile', async () => {
    const page = await browser.newPage();
    try {
      await openChannel(page, { relation: null, profileUnavailable: true });
      const actions = [];
      await page.route('**/api/commit/follow/user/?*', route => {
        const type = new URL(route.request().url()).searchParams.get('type');
        actions.push(type);
        return route.fulfill({ json: { status_code: 0, follow_status: Number(type) } });
      });

      const follow = page.getByRole('button', { name: 'Follow', exact: true });
      const unfollow = page.getByRole('button', { name: 'Unfollow', exact: true });
      const replacement = page.getByRole('button', { name: /^(Follow|Open on TikTok)$/ });
      await replacement.waitFor({ timeout: 5000 });
      assert.equal(await replacement.textContent(), 'Follow');
      await unfollow.waitFor();
      await page.keyboard.press('ArrowUp');
      await follow.and(page.locator('.focused')).waitFor();
      await page.keyboard.press('ArrowRight');
      await unfollow.and(page.locator('.focused')).waitFor();
      await page.keyboard.press('Enter');
      await unfollow.waitFor({ state: 'hidden' });
      await follow.and(page.locator('.focused')).waitFor();
      await page.keyboard.press('Enter');
      await follow.waitFor({ state: 'hidden' });
      await unfollow.and(page.locator('.focused')).waitFor();
      assert.equal(page.url(), 'https://tiktok.test/foryou');
      assert.deepEqual(actions, ['0', '1']);
    } finally {
      await page.close();
    }
  });

  await t.test('the viewer has no Follow button on their own profile and can still play a video', async () => {
    const page = await browser.newPage();
    try {
      await openChannel(page, { own: true });
      assert.equal(await page.getByRole('button', { name: 'Follow', exact: true }).count(), 0);
      await page.keyboard.press('Enter');
      await page.locator('.profile').waitFor({ state: 'hidden' });
    } finally {
      await page.close();
    }
  });
});
