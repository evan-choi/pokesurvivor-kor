import { test, expect, chromium } from '@playwright/test';
import path from 'node:path';

const extensionPath = path.resolve(process.env.PSKO_EXTENSION_PATH || 'extension');
const species = [
  [890, 'Eternatus', 'S'], [150, 'Mewtwo', 'A'], [243, 'Raikou', 'B'],
  [25, 'Pikachu', 'C'], [1, 'Bulbasaur', 'D'],
];
const tierHtml = species.map(([, name, tier], index) => `<div data-tier-block>
  <h3 id="tier-${tier.toLowerCase()}">${tier} tier</h3><table><tbody><tr>
  <td>${index + 1}</td><td><a href="/pokedex/${name.toLowerCase()}/">${name}</a></td>
  </tr></tbody></table></div>`).join('');
const dexHtml = '<table>' + species.map(([dex, name]) => `<tr><td><a href="/pokedex/${name.toLowerCase()}/"><span class="no">#${dex}</span>${name}</a></td></tr>`).join('') + '</table>';
const game = '<!doctype html><html><body><div id="tap-start">Press to start</div><div id="dex-grid"></div><script src="/js/app.min.js"></script></body></html>';
const tinyGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

let context, page, popup, gameFrame, popupUrl;
let failGuide = false;
let guideRequests = 0;
let imageRequests = [];
let errors = [];

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  await context.route('https://pokesurvivor.com/**', (route) => route.fulfill({
    contentType: 'text/html', body: game,
  }));
  await context.route('https://pokesurvivor.com/js/app.min.js', route => route.fulfill({
    contentType: 'text/javascript', body: `
      var registry = Object.create(null);
      window.testSave = null;
      registry.Collection = { owns(){}, upgradesOf(){}, get save(){return window.testSave;} };
      Object.defineProperty(window, 'firebase', { get(){throw Error('Authentication must not be read');} });
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function(key) {
        if (/^ps\\.(session|cloud|save)/.test(key)) throw Error('Stored accounts must not be read');
        return getItem.call(this, key);
      };
    `,
  }));
  await context.route('https://pokesurvivor.net/**', (route) => {
    guideRequests++;
    return failGuide ? route.fulfill({ status: 503, body: 'Unavailable' }) : route.fulfill({
      contentType: 'text/html', body: route.request().url().includes('/tier-list/') ? tierHtml : dexHtml,
    });
  });
  await context.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) => {
    imageRequests.push(route.request().url());
    if (/\/(25|10091)\.gif$/.test(route.request().url())) return route.fulfill({ status: 404, body: '' });
    if (/\/(9999|10250)\./.test(route.request().url())) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'image/gif', body: tinyGif });
  });
  page = await context.newPage();
  popup = await context.newPage();
  const management = await context.newPage();
  await management.goto('chrome://extensions');
  const id = await management.locator('extensions-item').filter({ hasText: 'PokéSurvivor' }).getAttribute('id');
  popupUrl = `chrome-extension://${id}/popup.html`;
  await management.close();
  popup.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => { await context?.close(); });

async function openPopup() {
  await page.bringToFront();
  await popup.goto(popupUrl);
  await expect(popup.locator('#refresh-collection')).toBeEnabled();
  await popup.evaluate(() => document.fonts.ready);
}

test.beforeEach(async () => {
  await popup.goto('about:blank');
  failGuide = false;
  guideRequests = 0;
  imageRequests = [];
  errors = [];
  await page.goto('https://pokesurvivor.com/');
  gameFrame = page.mainFrame();
  await gameFrame.locator('#dex-grid').waitFor({ state: 'attached' });
  await gameFrame.evaluate(() => {
    localStorage.clear();
    window.testSave = null;
  });
  await page.bringToFront();
  await popup.goto(popupUrl);
  await expect(popup.locator('#collection-status')).toContainText('플레이를 시작');
  await popup.evaluate(() => chrome.storage.local.clear());
  await gameFrame.evaluate(() => { window.testSave = { owned: { 243: {}, 890: {}, 25: {} } }; });
});

test('popup keeps its header and shows the collection or launch button according to open tabs', async ({}, testInfo) => {
  await openPopup();
  const github = popup.getByRole('link', { name: 'GitHub 저장소' });
  await expect(github).toHaveAttribute('href', 'https://github.com/evan-choi/pokesurvivor-kor');
  await expect(github).toHaveAttribute('target', '_blank');
  await expect(github).toHaveAttribute('rel', 'noopener noreferrer');
  const version = await popup.evaluate(() => 'v' + chrome.runtime.getManifest().version);
  await expect(popup.locator('#version')).toHaveText(version);
  const label = await popup.locator('#version').boundingBox();
  const heading = await popup.locator('h1').boundingBox();
  expect(label.x).toBeGreaterThan(heading.x + heading.width);
  expect(label.y + label.height).toBeLessThanOrEqual(heading.y + heading.height + 1);
  const headerBounds = await popup.locator('header').boundingBox();
  const githubBounds = await github.boundingBox();
  expect(Math.abs(githubBounds.y + githubBounds.height / 2 - headerBounds.y - headerBounds.height / 2)).toBeLessThan(1);
  expect(githubBounds.x + githubBounds.width).toBeCloseTo(headerBounds.x + headerBounds.width, 0);
  await expect(popup.locator('.play')).toBeHidden();
  await expect(popup.locator('.collection')).toBeVisible();
  await expect(popup.locator('#lan-direct, #lan-status')).toHaveCount(0);
  await expect(popup.locator('.help, footer')).toHaveCount(0);
  await popup.bringToFront();
  await popup.reload();
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  await expect(popup.locator('.play')).toBeHidden();
  await popup.locator('body').screenshot({ path: testInfo.outputPath('game-open.png') });
  await page.goto('about:blank');
  await popup.reload();
  await expect(popup.locator('.play')).toBeVisible();
  await expect(popup.locator('header')).toBeVisible();
  await expect(popup.locator('.collection')).toBeHidden();
  expect((await popup.locator('body').innerText()).replace(/\s+/g, ' ').trim()).toBe('POKÉSURVIVOR 한국어 모드 ' + version + ' 게임 열기 ↗');
  await popup.locator('body').screenshot({ path: testInfo.outputPath('game-closed.png') });
});

test('renders only owned Pokémon in tier order with Korean names and runtime images', async ({}, testInfo) => {
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  await expect(popup.locator('.pokemon-name a')).toHaveText(['무한다이노', '라이코', '피카츄']);
  await expect(popup.locator('.pokemon-rank')).toHaveText(['1위', '3위', '4위']);
  await expect(popup.locator('.tier')).toHaveText(['S', 'B', 'C']);
  await expect(popup.locator('.pokemon-name a').nth(1)).toHaveAttribute('href', 'https://pokesurvivor.net/pokedex/raikou/');
  await expect(popup.locator('.pokemon-image img').nth(1)).toHaveJSProperty('naturalWidth', 1);
  await expect(popup.locator('.pokemon-image img').nth(2)).toHaveAttribute('src', /\/25\.png$/);
  expect(imageRequests.some((url) => url.endsWith('/243.gif'))).toBe(true);
  expect(guideRequests).toBe(2);
  expect(await gameFrame.evaluate(() => window.testSave)).toEqual({ owned: { 243: {}, 890: {}, 25: {} } });
  expect(await popup.evaluate(() => chrome.storage.local.get(null))).not.toHaveProperty('owned');
  await popup.setViewportSize({ width: 380, height: 600 });
  await popup.locator('#pokemon-list').evaluate(list => {
    for (let i = 0; i < 20; i++) list.append(list.firstElementChild.cloneNode(true));
  });
  expect((await popup.locator('#pokemon-list').boundingBox()).height).toBeGreaterThan(300);
  expect(await popup.evaluate(() => document.documentElement.scrollWidth)).toBe(380);
  expect(await popup.locator('body').evaluate((body) => body.scrollHeight)).toBeLessThanOrEqual(600);
  await popup.locator('body').screenshot({ path: testInfo.outputPath('expanded-ranking.png') });
  await popup.locator('html').evaluate((root) => { root.style.fontFamily = 'system-ui'; });
  expect(await popup.locator('body').evaluate((body) => body.scrollHeight)).toBeLessThanOrEqual(600);
  expect(errors).toEqual([]);
});

test('searches owned names and numbers, preserves the query on refresh and keeps notices', async () => {
  await openPopup();
  const search = popup.getByRole('searchbox', { name: '보유 포켓몬 검색' });
  await expect(search).toBeEnabled();
  await expect(popup.locator('#collection-status')).toBeHidden();
  for (const [query, name] of [
    ['피카', '피카츄'], ['ㅍㅋㅊ', '피카츄'], ['피카추', '피카츄'],
    ['RAIKOU', '라이코'], ['raikouu', '라이코'], ['890', '무한다이노'],
  ]) {
    await search.fill(query);
    await expect(popup.locator('.pokemon-name a')).toHaveText([name]);
    await expect(popup.locator('#collection-count')).toHaveText('1 / 3마리');
  }
  await search.fill('없는 이름');
  await expect(popup.locator('.pokemon-row')).toHaveCount(0);
  await expect(popup.locator('#collection-status')).toHaveText('검색 결과가 없습니다.');
  await expect(popup.locator('#collection-count')).toHaveText('0 / 3마리');
  await search.fill('024');
  await expect(popup.locator('.pokemon-row')).toHaveCount(0);
  await search.fill('');
  await expect(popup.locator('.pokemon-name a')).toHaveText(['무한다이노', '라이코', '피카츄']);
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  await expect(popup.locator('#collection-status')).toBeHidden();
  await expect(popup.locator('body')).not.toContainText('전체 순위가 높은 순서입니다.');

  await search.fill('mewtwo');
  await gameFrame.evaluate(() => { window.testSave = { owned: { 150: {} } }; });
  failGuide = true;
  await popup.locator('#refresh-collection').click();
  await expect(search).toBeEnabled();
  await expect(search).toHaveValue('mewtwo');
  await expect(popup.locator('.pokemon-name a')).toHaveText(['뮤츠']);
  await expect(popup.locator('#collection-count')).toHaveText('1 / 1마리');
  await expect(popup.locator('#collection-status')).toContainText('마지막으로 저장한 티어');
  expect(errors).toEqual([]);
});

test('opens the toolbar popup and displays the active game collection', async () => {
  await openPopup();
  try {
    await popup.evaluate(() => chrome.action.openPopup());
    await expect.poll(() => popup.evaluate(() => chrome.extension.getViews({ type: 'popup' })
      .map((view) => view.document.querySelector('#collection-count')?.textContent))).toEqual(['3마리']);
    await popup.evaluate(() => Promise.all(chrome.extension.getViews({ type: 'popup' }).map((view) => view.document.fonts.ready)));
    const views = await popup.evaluate(() => chrome.extension.getViews({ type: 'popup' }).map((view) => ({
      names: [...view.document.querySelectorAll('.pokemon-name a')].map((node) => node.textContent),
      visible: view.document.visibilityState,
      width: view.innerWidth,
      height: view.innerHeight,
    })));
    expect(views).toHaveLength(1);
    expect(views[0].names).toEqual(['무한다이노', '라이코', '피카츄']);
    expect(views[0].visible).toBe('visible');
    expect(views[0].width).toBeGreaterThan(0);
    expect(views[0].width).toBeLessThanOrEqual(800);
    expect(views[0].height).toBeGreaterThan(0);
    expect(views[0].height).toBeLessThanOrEqual(600);
  } finally {
    await popup.evaluate(() => chrome.extension.getViews({ type: 'popup' }).forEach((view) => view.close()));
  }
});

test('popup remains visible and usable while the guide is slow', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let requests = 0;
  const delayGuide = async (route) => {
    requests++;
    await pending;
    await route.fallback();
  };
  await context.route('https://pokesurvivor.net/**', delayGuide);
  try {
    await page.bringToFront();
    await popup.goto(popupUrl);
    await expect.poll(() => requests).toBe(2);
    await expect(popup.locator('#collection-status')).toHaveText('티어 불러오는 중…');
    await expect(popup.getByRole('heading', { name: '한국어 모드' })).toBeVisible();
    await expect(popup.locator('.collection')).toBeVisible();
    await expect(popup.locator('#refresh-collection')).toBeDisabled();
    await expect(popup.locator('#lan-direct, #lan-status')).toHaveCount(0);
    release();
    await expect(popup.locator('#collection-count')).toHaveText('3마리');
  } finally {
    release();
    await context.unroute('https://pokesurvivor.net/**', delayGuide);
  }
});

test('refresh reads account changes, uses cached ranks on reopen and labels stale fallback', async () => {
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  guideRequests = 0;
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  expect(guideRequests).toBe(0);
  await gameFrame.evaluate(() => { window.testSave = { owned: { 150: {} } }; });
  failGuide = true;
  await popup.locator('#refresh-collection').click();
  await expect(popup.locator('.pokemon-name a')).toHaveText(['뮤츠']);
  await expect(popup.locator('#collection-status')).toContainText('마지막으로 저장한 티어');
  await expect(popup.locator('#tier-updated')).toContainText('티어 확인:');
  await expect(popup.locator('#refresh-collection')).toBeEnabled();
});

test('shows actionable errors without cached ranks and handles empty or logged-out accounts', async () => {
  failGuide = true;
  await openPopup();
  await expect(popup.locator('#collection-status')).toContainText('티어를 불러오지 못했습니다');
  await expect(popup.locator('.pokemon-row')).toHaveCount(0);
  await gameFrame.evaluate(() => { window.testSave = { owned: {} }; });
  await popup.locator('#refresh-collection').click();
  await expect(popup.locator('#collection-count')).toHaveText('0마리');
  await expect(popup.locator('#collection-status')).toContainText('아직 보유한 포켓몬이 없습니다');
  await gameFrame.evaluate(() => { window.testSave = null; });
  await popup.locator('#refresh-collection').click();
  await expect(popup.locator('#collection-status')).toContainText('플레이를 시작');
  await page.goto('about:blank');
  await openPopup();
  await expect(popup.locator('.collection')).toBeHidden();
  await expect(popup.locator('.play')).toBeVisible();
});

test('keeps species absent from the ranking and handles missing images', async () => {
  await gameFrame.evaluate(() => { window.testSave = { owned: { 9999: true, 243: true } }; });
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('2마리');
  await expect(popup.locator('.pokemon-rank')).toHaveText(['3위', '순위 없음']);
  await expect(popup.locator('.pokemon-name strong')).toHaveText('도감 #9999');
  await expect(popup.locator('.pokemon-image span')).toHaveText('이미지 없음');
});

test('shows regional forms with their own names and sprites while keeping them unranked', async () => {
  await gameFrame.evaluate(() => { window.testSave = { owned: { 243: true, 500019: true, 510052: true, 520128: true } }; });
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('4마리');
  await expect(popup.locator('.pokemon-name strong')).toHaveText([
    '꼬렛 (알로라의 모습)', '나옹 (가라르의 모습)', '켄타로스 (팔데아의 모습·컴뱃종)',
  ]);
  await expect(popup.locator('.pokemon-name small')).toHaveText(['No. 243', 'No. 019', 'No. 052', 'No. 128']);
  await expect(popup.locator('.pokemon-rank')).toHaveText(['3위', '순위 없음', '순위 없음', '순위 없음']);
  await expect(popup.locator('.tier')).toHaveText(['B', '—', '—', '—']);
  await expect(popup.locator('.pokemon-row').nth(1).locator('img')).toHaveAttribute('src', /\/10091\.png$/);
  await expect(popup.locator('.pokemon-row').nth(2).locator('img')).toHaveAttribute('src', /\/10161\.gif$/);
  await expect(popup.locator('.pokemon-row').nth(3).locator('.pokemon-image span')).toHaveText('이미지 없음');
  expect(imageRequests.some(url => /\/(500019|510052|520128)\./.test(url))).toBe(false);
  expect(await gameFrame.evaluate(() => window.testSave)).toEqual({ owned: { 243: true, 500019: true, 510052: true, 520128: true } });
  const search = popup.getByRole('searchbox', { name: '보유 포켓몬 검색' });
  for (const query of ['alolan', '500019', '019']) {
    await search.fill(query);
    await expect(popup.locator('.pokemon-name strong')).toHaveText(['꼬렛 (알로라의 모습)']);
    await expect(popup.locator('#collection-count')).toHaveText('1 / 4마리');
  }
  await search.fill('가라르');
  await expect(popup.locator('.pokemon-name strong')).toHaveText(['나옹 (가라르의 모습)']);
});

test('uses still images when reduced motion is requested', async () => {
  await popup.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await openPopup();
    await expect(popup.locator('#collection-count')).toHaveText('3마리');
    await expect(popup.locator('.pokemon-image img').nth(1)).toHaveAttribute('src', /\/pokemon\/243\.png$/);
    expect(imageRequests.some((url) => url.endsWith('.gif'))).toBe(false);
  } finally {
    await popup.emulateMedia({ reducedMotion: 'no-preference' });
  }
});

test('refreshes expired cache and refuses corrupt cached data when the guide is unavailable', async () => {
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  await popup.evaluate(async () => {
    const { tierCache } = await chrome.storage.local.get('tierCache');
    tierCache.fetchedAt = Date.now() - 25 * 60 * 60 * 1000;
    await chrome.storage.local.set({ tierCache });
  });
  guideRequests = 0;
  await openPopup();
  await expect(popup.locator('#collection-count')).toHaveText('3마리');
  expect(guideRequests).toBe(2);
  await popup.evaluate(() => chrome.storage.local.set({ tierCache: { entries: [], fetchedAt: Date.now() } }));
  failGuide = true;
  await popup.locator('#refresh-collection').click();
  await expect(popup.locator('#collection-status')).toContainText('티어를 불러오지 못했습니다');
  await expect(popup.locator('.pokemon-row')).toHaveCount(0);
});

test('parses source tables without running remote scripts and rejects changed or unsafe markup', async () => {
  await openPopup();
  const result = await popup.evaluate(async ({ tierHtml, dexHtml }) => {
    const { parseRankings } = await import('./owned-pokemon.mjs');
    const rankings = parseRankings(tierHtml + '<script>window.remoteScriptRan = true;</script>', dexHtml);
    const invalid = [
      '', tierHtml.replace('tier-d', 'tier-other'),
      tierHtml.replace('>5</td>', '>4</td>'),
      tierHtml.replace('/pokedex/eternatus/', 'https://evil.example/pokedex/eternatus/'),
    ];
    return {
      rankings, remoteScriptRan: Boolean(window.remoteScriptRan),
      rejected: invalid.map((html) => { try { parseRankings(html, dexHtml); return false; } catch { return true; } }),
    };
  }, { tierHtml, dexHtml });
  expect(result.rankings).toHaveLength(5);
  expect(result.rankings[2]).toMatchObject({ dex: 243, name: 'Raikou', tier: 'B', rank: 3 });
  expect(result.remoteScriptRan).toBe(false);
  expect(result.rejected).toEqual([true, true, true, true]);
});
