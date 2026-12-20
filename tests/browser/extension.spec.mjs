import { test, expect, chromium } from '@playwright/test';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const extensionPath = path.resolve(process.env.PSKO_EXTENSION_PATH || 'extension');
const { moves: shopMoves } = JSON.parse(readFileSync(new URL('../fixtures/official-game-moves.json', import.meta.url), 'utf8'));
const game = `<!doctype html><html lang="en"><body>
  <div id="tap-start">Press to start</div>
  <section id="scr-settings"><h1>Settings</h1>
    <div id="set-tabs">
      <button data-t="sound">Sound</button><button data-t="gfx" class="on">Graphics</button>
      <button data-t="ctl">Controls</button><button data-t="a11y">Accessibility</button>
      <button data-t="acc">Account</button><button data-t="about">About</button>
    </div><div id="set-body">
    <div translate="no"><button data-lang="es">Español</button><button data-lang="en" class="on">English</button></div>
  </div></section>
  <p id="pokemon">Bulbasaur</p><p id="dynamic">Fire</p>
  <p id="untouched" translate="no">Fire</p><input value="Bulbasaur" placeholder="Password">
  <div id="cards"><div class="card"><div class="nm">Psychic <span class="tag-chip">Psychic</span></div></div></div>
  <div id="dex-detail"><p>Starts with <b class="gold">Psíquico</b></p><p class="move-icons"><span title="Psychic">icon</span></p></div>
  <div contenteditable="true">Fire</div><canvas id="canvas"></canvas>
  <script>
    window.englishClicks = 0;
    document.querySelector('[data-lang="en"]').onclick = () => { window.englishClicks++; };
    const graphicsMarkup = document.querySelector('#set-body').innerHTML;
    document.querySelectorAll('#set-tabs [data-t]').forEach(button => {
      button.onclick = () => {
        document.querySelectorAll('#set-tabs [data-t]').forEach(tab => tab.classList.toggle('on', tab === button));
        document.querySelector('#set-body').innerHTML = button.dataset.t === 'gfx'
          ? graphicsMarkup : '<h3>' + button.textContent + '</h3>';
        const english = document.querySelector('[data-lang="en"]');
        if (english) english.onclick = () => { window.englishClicks++; };
      };
    });
  </script>
</body></html>`;

let context;
let page;
let frame;
let popup;
let errors;

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`,
      '--allow-loopback-in-peer-connection'],
  });
  await context.route('https://pokesurvivor.com/**', (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<html><body><h1>Host page</h1><iframe srcdoc="${game.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe></body></html>`,
  }));
  page = await context.newPage();
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const management = await context.newPage();
  await management.goto('chrome://extensions');
  const item = management.locator('extensions-item').filter({ hasText: 'PokéSurvivor' });
  await expect(item).toHaveCount(1);
  const id = await item.getAttribute('id');
  popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await management.close();
});

test.afterAll(async () => { await context?.close(); });

test.beforeEach(async () => {
  await popup.evaluate(() => chrome.storage.local.set({ enabled: true }));
  await page.goto('https://pokesurvivor.com/');
  frame = page.frameLocator('iframe');
  await popup.reload();
  await expect(frame.locator('#pokemon')).toHaveText('이상해씨');
  await frame.locator('body').evaluate(() => document.fonts.ready);
});

test('popup omits game settings and ignores the retired debug preference', async ({}, testInfo) => {
  await expect(popup.locator('#enabled, #debug, #debug-status, #status, #lan-direct, #lan-status')).toHaveCount(0);
  await expect(popup.getByRole('switch')).toHaveCount(0);
  await popup.evaluate(() => chrome.storage.local.set({ debug: true }));
  await page.reload();
  const network = await frame.locator('body').evaluate(() => new Promise(resolve => {
    document.addEventListener('psko:network-settings', e => resolve(e.detail), { once: true });
    document.dispatchEvent(new Event('psko:network-ready'));
  }));
  expect(network.debug).toBe(false);
  await expect(frame.locator('#psko-debug')).toHaveCount(0);
  await popup.locator('body').screenshot({ path: testInfo.outputPath('collection-popup.png') });
});

test('network settings preserve native tab order and persist across rendering and reload', async () => {
  const networkTab = frame.locator('#set-tabs [data-t="network"]');
  const lan = frame.locator('#psko-lan-direct');
  await expect(networkTab).toHaveText('네트워크');
  expect(await frame.locator('#set-tabs [data-t]').evaluateAll(tabs => tabs.map(tab => tab.dataset.t)))
    .toEqual(['sound', 'gfx', 'ctl', 'a11y', 'network', 'acc', 'about']);
  await networkTab.click();
  await expect(lan).toHaveAttribute('role', 'switch');
  await expect(frame.locator('#psko-network-guides a')).toHaveText(['같은 공유기 연결', 'Radmin VPN 연결']);
  await expect(lan).toHaveAttribute('aria-checked', 'false');
  await expect(lan).toHaveText('아니요');
  try {
    await lan.click();
    await expect(lan).toHaveAttribute('aria-checked', 'true');
    await expect(lan).toHaveText('예');
    expect((await popup.evaluate(() => chrome.storage.local.get('lanDirect'))).lanDirect).toBe(true);
    await frame.locator('#set-tabs [data-t="acc"]').click();
    await expect(lan).toHaveCount(0);
    await networkTab.click();
    await expect(lan).toHaveCount(1);
    await expect(lan).toHaveAttribute('aria-checked', 'true');
    await page.reload();
    await networkTab.click();
    await expect(lan).toHaveAttribute('aria-checked', 'true');
    await expect(networkTab).toHaveCount(1);
    await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
    await expect(networkTab).toHaveText('Network');
    await expect(frame.locator('#psko-network-guides a')).toHaveText(['Same router', 'Radmin VPN']);
    await expect(lan).toHaveText('Yes');
    await lan.click();
    await expect(lan).toHaveAttribute('aria-checked', 'false');
    await expect(lan).toHaveText('No');
    expect((await popup.evaluate(() => chrome.storage.local.get('lanDirect'))).lanDirect).toBe(false);
  } finally {
    await popup.evaluate(() => chrome.storage.local.set({ enabled: true, lanDirect: false }));
  }
});

test('LAN switch persists, preserves existing peers and allows a direct data channel', async ({}, testInfo) => {
  try {
    // Expose loopback to this same-machine test even with a VPN; no media is captured.
    await context.grantPermissions(['microphone'], { origin: 'https://pokesurvivor.com' });
    await page.reload();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('iframe').evaluate(node => { node.style.cssText = 'width:1100px;height:800px'; });
    await frame.locator('#set-tabs [data-t="network"]').click();
    const lan = frame.locator('#psko-lan-direct');
    await expect(lan).toBeEnabled();
    await expect(lan).toHaveAttribute('aria-checked', 'false');
    await frame.locator('body').evaluate(() => {
      window.oldPeer = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: 'relay' });
    });
    await lan.click();
    await expect(lan).toHaveAttribute('aria-checked', 'true');
    await expect(frame.locator('#psko-network-status')).toBeHidden();
    await expect.poll(() => frame.locator('body').evaluate(() => {
      const pc = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: 'relay' });
      const policy = pc.getConfiguration().iceTransportPolicy;
      pc.close();
      return policy;
    })).toBe('all');
    expect(await frame.locator('body').evaluate(() => oldPeer.getConfiguration().iceTransportPolicy)).toBe('relay');
    await frame.locator('body').evaluate(() => oldPeer.close());
    await frame.locator('#set-tabs [data-t="acc"]').click();
    await frame.locator('#set-tabs [data-t="network"]').click();
    await expect(lan).toHaveAttribute('aria-checked', 'true');
    // The non-game host document must retain the browser's original policy.
    expect(await page.evaluate(() => {
      const pc = new RTCPeerConnection({ iceTransportPolicy: 'relay' });
      const policy = pc.getConfiguration().iceTransportPolicy;
      pc.close();
      return policy;
    })).toBe('relay');
    await page.bringToFront();
    await frame.locator('body').evaluate(async () => {
      const a = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: 'relay' });
      const b = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: 'relay' });
      window.lanTestPeers = [a, b];
      const gather = pc => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ICE gathering timed out')), 5000);
        const check = () => {
          if (pc.iceGatheringState !== 'complete') return;
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', check);
          resolve();
        };
        pc.addEventListener('icegatheringstatechange', check);
        check();
      });
      const channel = a.createDataChannel('s', { ordered: false, maxRetransmits: 0 });
      window.generalChannel = a.createDataChannel('g', { negotiated: true, id: 9 });
      b.createDataChannel('g', { negotiated: true, id: 9 });
      window.lanTestChannel = channel;
      window.echoes = 0;
      channel.onmessage = () => { window.echoes++; };
      b.ondatachannel = event => { event.channel.onmessage = message => event.channel.send(message.data); };
      await a.setLocalDescription(await a.createOffer());
      await gather(a);
      await b.setRemoteDescription(a.localDescription);
      await b.setLocalDescription(await b.createAnswer());
      await gather(b);
      await a.setRemoteDescription(b.localDescription);
    });
    await expect.poll(() => frame.locator('body').evaluate(() => lanTestChannel.readyState)).toBe('open');
    await frame.locator('body').evaluate(async () => {
      for (let i = 0; i < 4; i++) {
        lanTestChannel.send('test');
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      await new Promise(resolve => setTimeout(resolve, 400));
      for (let i = 0; i < 4; i++) {
        lanTestChannel.send('test');
        await new Promise(resolve => setTimeout(resolve, 60));
      }
    });
    await expect.poll(() => frame.locator('body').evaluate(() => echoes)).toBe(8);
    await lan.click();
    await expect(lan).toHaveAttribute('aria-checked', 'false');
    expect(await frame.locator('body').evaluate(() => lanTestPeers[0].getConfiguration().iceTransportPolicy)).toBe('all');
    await frame.locator('body').evaluate(() => lanTestPeers.forEach(pc => pc.close()));
  } finally {
    await context.clearPermissions();
    await frame.locator('body').evaluate(() => {
      window.oldPeer?.close();
      window.lanTestPeers?.forEach(pc => pc.close());
    });
    await popup.evaluate(() => chrome.storage.local.set({ debug: false, lanDirect: false }));
  }
});

test('loads in srcdoc, translates dynamic text and attributes, preserves player input', async () => {
  await expect(frame.locator('h1')).toHaveText('설정');
  await expect(frame.locator('input')).toHaveAttribute('placeholder', '비밀번호');
  await expect(frame.locator('input')).toHaveValue('Bulbasaur');
  await expect(frame.locator('#untouched')).toHaveText('Fire');
  await expect(frame.locator('[contenteditable]')).toHaveText('Fire');
  await expect(page.locator('h1')).toHaveText('Host page');
  await frame.locator('#dynamic').evaluate((node) => { node.firstChild.nodeValue = 'Water Gun'; });
  await expect(frame.locator('#dynamic')).toHaveText('물대포');
  await frame.locator('#dynamic').evaluate((node) => { node.innerHTML = '<strong>Charmander</strong>'; });
  await expect(frame.locator('#dynamic strong')).toHaveText('파이리');
  expect(errors).toEqual([]);
});

test('translates the official game directly on root and localized pages', async () => {
  for (const url of ['https://pokesurvivor.com/', 'https://pokesurvivor.com/en/', 'https://www.pokesurvivor.com/']) {
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: game }));
    try {
      await page.goto(url);
      await expect(page.locator('#pokemon')).toHaveText('이상해씨');
      await expect(page.locator('[data-psko-language]')).toHaveAttribute('aria-pressed', 'true');
      await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
      await expect(page.locator('#pokemon')).toHaveText('Bulbasaur');
      await popup.evaluate(() => chrome.storage.local.set({ enabled: true }));
    } finally {
      await page.unroute(url);
    }
  }
  expect(errors).toEqual([]);
});

test('game language buttons restore originals and persist on reload', async () => {
  await expect(frame.locator('[data-psko-language]')).toHaveAttribute('aria-pressed', 'true');
  await frame.locator('[data-lang="en"]').click();
  await expect(frame.locator('#pokemon')).toHaveText('Bulbasaur');
  expect((await popup.evaluate(() => chrome.storage.local.get('enabled'))).enabled).toBe(false);
  expect(await frame.locator('body').evaluate(() => window.englishClicks)).toBe(1);
  await page.reload();
  await expect(frame.locator('#pokemon')).toHaveText('Bulbasaur');
  await frame.locator('[data-psko-language]').click();
  await expect(frame.locator('#pokemon')).toHaveText('이상해씨');
  expect((await popup.evaluate(() => chrome.storage.local.get('enabled'))).enabled).toBe(true);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#pokemon')).toHaveText('Bulbasaur');
  await expect(frame.locator('[data-psko-language]')).toHaveAttribute('aria-pressed', 'false');
  expect(errors).toEqual([]);
});

test('canvas uses Korean measurements and preserves drawing state', async () => {
  const widths = () => frame.locator('canvas').evaluate((canvas) => {
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 22px monospace';
    const font = ctx.font;
    ctx.fillText('Bulbasaur', 0, 30);
    ctx.strokeText('Settings', 0, 60);
    return { english: ctx.measureText('Bulbasaur').width, korean: ctx.measureText('이상해씨').width, font: ctx.font, originalFont: font };
  });
  const translated = await widths();
  expect(translated.english).toBe(translated.korean);
  expect(translated.font).toBe(translated.originalFont);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#pokemon')).toHaveText('Bulbasaur');
  const original = await widths();
  expect(original.english).not.toBe(original.korean);
  expect(original.font).toBe(original.originalFont);
  expect(errors).toEqual([]);
});

test('move titles and tooltips use move names while type badges retain type names', async () => {
  await expect(frame.locator('#cards .nm')).toHaveText('사이코키네시스 에스퍼');
  await expect(frame.locator('#dex-detail b')).toHaveText('사이코키네시스');
  await expect(frame.locator('.move-icons span')).toHaveAttribute('title', '사이코키네시스');
  const widths = await frame.locator('canvas').evaluate((canvas) => {
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 20px monospace';
    return [ctx.measureText('Psychic').width, ctx.measureText('사이코키네시스').width];
  });
  expect(widths[0]).toBe(widths[1]);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#cards .nm')).toHaveText('Psychic Psychic');
  await expect(frame.locator('.move-icons span')).toHaveAttribute('title', 'Psychic');
});

test('Mega Evolution choices translate type and ability names together', async () => {
  await frame.locator('body').evaluate(body => {
    body.insertAdjacentHTML('beforeend', `<div id="pow-cards">
      <div class="ds">Grass / Poison · Sebo</div>
      <div class="ds">불꽃 / 드래곤 · Garra Dura</div>
      <div class="ds">Fire / Flying · Drought</div>
    </div>`);
  });
  await expect(frame.locator('#pow-cards .ds')).toHaveText([
    '풀 / 독 · 두꺼운지방', '불꽃 / 드래곤 · 단단한발톱', '불꽃 / 비행 · 가뭄',
  ]);
  expect(errors).toEqual([]);
});

test('starting move selections use move names after rerenders and preserve type badges', async () => {
  for (const [choose, psychic, hex, suffix] of [
    ['Elegir', 'Psíquico', 'Infortunio', '(de serie)'], ['Choose', 'Psychic', 'Hex', '(default)'],
  ]) {
    await frame.locator('body').evaluate((body, { choose, psychic, hex, suffix }) => {
      document.querySelector('#upg-list')?.remove();
      const list = document.createElement('div');
      list.id = 'upg-list';
      list.innerHTML = `<button data-start>${choose}: ${psychic}</button><button data-start2>${choose}: ${psychic}</button>
        <div class="ban-moves"><button class="chip">${hex} ${suffix}</button></div><span class="type">${psychic}</span>`;
      body.append(list);
    }, { choose, psychic, hex, suffix });
    await expect(frame.locator('#upg-list [data-start]')).toHaveText('선택: 사이코키네시스');
    await expect(frame.locator('#upg-list [data-start2]')).toHaveText('선택: 사이코키네시스');
    await expect(frame.locator('#upg-list .chip')).toHaveText('병상첨병 (기본)');
    await expect(frame.locator('#upg-list .type')).toHaveText('에스퍼');
    await frame.locator('#upg-list [data-start2]').evaluate(button => { button.textContent = '선택: Psychic'; });
    await expect(frame.locator('#upg-list [data-start2]')).toHaveText('선택: 사이코키네시스');
    await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
    await expect(frame.locator('#upg-list [data-start]')).toHaveText(`${choose}: ${psychic}`);
    await expect(frame.locator('#upg-list .type')).toHaveText(psychic);
    await popup.evaluate(() => chrome.storage.local.set({ enabled: true }));
    await expect(frame.locator('#upg-list [data-start]')).toHaveText('선택: 사이코키네시스');
  }
});

test('upgrade choices leave room for descriptions at desktop and mobile widths', async () => {
  await page.locator('iframe').evaluate(iframe => {
    iframe.style.width = '100%';
    iframe.style.height = '1600px';
    iframe.style.border = '0';
    document.body.style.margin = '0';
  });
  await frame.locator('body').evaluate(body => {
    // Match the game's upgrade grid and card structure, including its new item selector.
    body.insertAdjacentHTML('beforeend', `
      <style>
        #upg-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; max-width: 760px; margin: 16px; }
        #upg-list, #upg-list * { box-sizing: border-box; }
        .upg-item { display: grid; grid-template-columns: 40px 1fr auto; gap: 10px; align-items: center; padding: 12px; border: 2px solid; }
        .upg-btns { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
        #upg-list .btn { padding: 7px 10px; font-size: 14px; }
      </style>
      <div id="upg-list">
        ${['data-start', 'data-start2', 'data-ban', 'data-sitem'].map(attribute => `
          <div class="panel upg-item">
            <div class="ic">▶</div>
            <div><b>시작 도구</b><span>선택한 도구를 지닌 채 시작합니다. 도구 1개를 소비합니다.</span><div>■</div></div>
            <div class="upg-btns"><button class="btn" ${attribute}>선택: 없음</button><button class="btn" data-buy disabled>최대</button></div>
          </div>`).join('')}
        <div class="panel upg-item" id="ordinary-upgrade">
          <div class="ic">▶</div><div><b>체력</b><span>최대 체력이 증가합니다.</span></div>
          <div class="upg-btns"><button class="btn" data-buy>100</button></div>
        </div>
      </div>`);
  });
  for (const label of ['선택: 없음', '선택: 구애스카프 (99개)']) {
    await frame.locator('#upg-list [data-sitem]').evaluate((button, label) => { button.textContent = label; }, label);
    for (const width of [1400, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      const choices = await frame.locator('#upg-list .upg-item:not(#ordinary-upgrade)').evaluateAll(cards => cards.map(card => {
        const description = card.children[1].getBoundingClientRect();
        const actions = card.querySelector('.upg-btns').getBoundingClientRect();
        const bounds = card.getBoundingClientRect();
        return { width: description.width, below: actions.top >= description.bottom,
          fits: card.scrollWidth <= card.clientWidth && actions.right <= bounds.right };
      }));
      expect(choices).toHaveLength(4);
      expect(choices.every(card => card.width >= 120 && card.below && card.fits), JSON.stringify({ width, label, choices })).toBe(true);
      const ordinary = await frame.locator('#ordinary-upgrade').evaluate(card => {
        const text = card.children[1].getBoundingClientRect();
        const actions = card.querySelector('.upg-btns').getBoundingClientRect();
        return actions.left >= text.right && actions.top < text.bottom && actions.bottom > text.top;
      });
      expect(ordinary).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test('partner selection remains a complete sentence after the game updates the button', async () => {
  await frame.locator('#dex-detail').evaluate((detail) => {
    const button = document.createElement('button');
    button.id = 'dex-pick';
    button.textContent = 'Elegir de compañero';
    detail.append(button);
  });
  const button = frame.locator('#dex-pick');
  await expect(button).toHaveText('파트너로 선택');
  // The game's own Spanish/English translator may run before the extension.
  await button.evaluate((element) => { element.textContent = 'Choose de partner'; });
  await expect(button).toHaveText('파트너로 선택');
  await button.evaluate((element) => { element.textContent = 'Elegir de compañero (shiny)'; });
  await expect(button).toHaveText('파트너로 선택 (색이 다른)');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(button).toHaveText('Elegir de compañero (shiny)');
  expect(errors).toEqual([]);
});

test('starter info translates move and personality changes while preserving the type label', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', '<span id="starter-info"><span class="type">Fire</span> Ember · Loner, Proud</span>');
  });
  const info = frame.locator('#starter-info');
  await expect(info).toHaveText('불꽃 불꽃세례 · 독립적, 자부심');
  await info.evaluate((element) => {
    element.innerHTML = '<span class="type">Psychic</span> Psychic · Proud, Clever';
  });
  await expect(info).toHaveText('에스퍼 사이코키네시스 · 자부심, 영리함');
  await info.evaluate((element) => {
    element.innerHTML = '<span class="type">Psychic</span> Confusion · Chaotic, Shy';
  });
  await expect(info).toHaveText('에스퍼 염동력 · 예측 불가, 수줍음');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(info).toHaveText('Psychic Confusion · Chaotic, Shy');
  expect(errors).toEqual([]);
});

test('shop translates every rotating TM while keeping type badges and prices intact', async () => {
  for (const language of [0, 1]) {
    await frame.locator('body').evaluate((body, { moves, language }) => {
      document.querySelector('#scr-shop')?.remove();
      const shop = document.createElement('section');
      shop.id = 'scr-shop';
      shop.innerHTML = '<h2>Today’s TMs</h2><div id="shop-body"></div>';
      for (const move of moves) {
        const card = document.createElement('div');
        card.className = 'upg-item';
        const title = document.createElement('b');
        title.textContent = `${language ? 'TM' : 'MT'} ${move.name[language]}`;
        const type = document.createElement('span');
        type.className = 'tag-chip';
        type.textContent = language ? 'Psychic' : 'Psíquico';
        title.append(type);
        const category = document.createElement('span');
        category.className = 'tag-chip cat';
        category.textContent = language ? 'Special' : 'Especial';
        const description = document.createElement('div');
        description.className = 'sub';
        description.textContent = move.desc[language];
        const price = document.createElement('button');
        price.textContent = '1,500';
        card.append(title, category, description, price);
        shop.querySelector('#shop-body').append(card);
      }
      body.append(shop);
    }, { moves: shopMoves, language });
    const titles = frame.locator('#shop-body .upg-item b');
    await expect.poll(() => titles.evaluateAll((nodes) => nodes.map((node) => node.firstChild.nodeValue)))
      .toEqual(shopMoves.map((move) => `기술머신 ${move.name[2]}`));
    await expect(frame.locator('#shop-body b .tag-chip')).toHaveText(shopMoves.map(() => '에스퍼'));
    await expect(frame.locator('#shop-body .cat')).toHaveText(shopMoves.map(() => '특수'));
    expect(await frame.locator('#shop-body .sub').allTextContents()).toEqual(expect.arrayContaining([expect.stringContaining('마비')]));
    expect((await frame.locator('#shop-body .sub').allTextContents()).some((text) => /[A-Za-z]/.test(text.replace(/\bHP\b/g, '')))).toBe(false);
    await expect(frame.locator('#shop-body button')).toHaveText(shopMoves.map(() => '1,500'));
  }
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  expect(await frame.locator('#shop-body .upg-item b').first().evaluate((node) => node.firstChild.nodeValue)).toBe('TM Tackle');
  expect(errors).toEqual([]);
});

test('translates authored protected notices without translating player names or room codes', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `
      <div id="news-body"><article class="news-day" translate="no"><h3>Recover your account with Gmail</h3></article></div>
      <span translate="no" id="player-name" title="Ver su Profile">Pikachu</span>
      <b translate="no" id="room-code">FIRE012345</b>
      <div id="user-pill"><span translate="no">Guest</span><i class="sync guest"></i></div>
      <div id="menu-banner"><span class="mb-count" translate="no">4d 11:19:51</span></div>
    `);
  });
  await expect(frame.locator('#news-body h3')).toHaveText('Gmail로 계정 복구');
  await expect(frame.locator('#player-name')).toHaveText('Pikachu');
  await expect(frame.locator('#player-name')).toHaveAttribute('title', '프로필 보기');
  await expect(frame.locator('#room-code')).toHaveText('FIRE012345');
  await expect(frame.locator('#user-pill span')).toHaveText('게스트');
  await expect(frame.locator('#menu-banner .mb-count')).toHaveText('4일 11:19:51');
  await frame.locator('#menu-banner .mb-count').evaluate(element => { element.textContent = '4d 11:19:50'; });
  await expect(frame.locator('#menu-banner .mb-count')).toHaveText('4일 11:19:50');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#news-body h3')).toHaveText('Recover your account with Gmail');
  await expect(frame.locator('#player-name')).toHaveAttribute('title', 'Ver su Profile');
  await expect(frame.locator('#menu-banner .mb-count')).toHaveText('4d 11:19:50');
});

test('resolves ambiguous action labels and keeps keyboard hints intact', async () => {
  await frame.locator('body').evaluate((body) => {
    document.querySelector('#set-body').insertAdjacentHTML('beforeend', '<div id="key-choice"><kbd>Esc</kbd> o <kbd>P</kbd></div>');
    body.insertAdjacentHTML('beforeend', `
      <label class="bind-slot"><select><option value="">Free</option></select></label>
      <button id="save-layout">Save</button>
      <section id="scr-pause"><p class="kbd-hint"><kbd>WASD</kbd> move · <kbd>1</kbd>–<kbd>4</kbd> move · </p></section>
    `);
  });
  await expect(frame.locator('.bind-slot option')).toHaveText('빈 슬롯');
  await expect(frame.locator('#save-layout')).toHaveText('저장');
  await expect(frame.locator('#key-choice')).toHaveText('Esc 또는 P');
  await expect(frame.locator('.kbd-hint')).toHaveText('WASD 이동 · 1–4 기술 ·');
  expect(errors).toEqual([]);
});

test('multiplayer waiting messages preserve names and translate list separators', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', '<p id="lvl-wait">Faltan por elegir: Pikachu, Alice y tú</p>');
  });
  await expect(frame.locator('#lvl-wait')).toHaveText('아직 선택 중: Pikachu, Alice, 나');
  await frame.locator('#lvl-wait').evaluate((node) => { node.textContent = 'Waiting for Lucky Robin y Brave Otter…'; });
  await expect(frame.locator('#lvl-wait')).toHaveText('Lucky Robin, Brave Otter 대기 중…');
});

test('profile title selector keeps its action on a separate line with and without unlocked titles', async () => {
  await page.locator('iframe').evaluate((iframe) => {
    iframe.style.width = '100%';
    iframe.style.height = '600px';
    iframe.style.border = '0';
    document.body.style.margin = '0';
  });
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `
      <style>
        #goals-body { width: calc(100% - 32px); max-width: 760px; margin: 16px; }
        #goals-body, #goals-body * { box-sizing: border-box; }
        #goals-body .field { width: 100%; padding: 10px 12px; border: 2px solid; font-size: 17px; }
        #goals-body .btn { padding: 10px 20px; border: 3px solid; font-size: 17px; }
      </style>
      <section id="scr-goals"><div id="goals-body"></div></section>
    `);
  });
  const select = frame.locator('#goals-body > select');
  const button = frame.locator('#goals-body > button');
  for (const hasTitle of [false, true]) {
    await frame.locator('#goals-body').evaluate((body, hasTitle) => {
      // The game omits this block-level hint once the player earns a title.
      const hint = hasTitle ? '' : '<p class="note">Consigue logros para desbloquear títulos.</p>';
      const titleOption = hasTitle ? '<option value="bright">Brillante</option>' : '';
      body.innerHTML = '<h3>Título</h3><select class="field" style="max-width:320px"><option value="">(Sin título)</option>' + titleOption + '</select>' + hint + '<button class="btn gold" style="margin-top:16px">Ver mi perfil público</button>';
    }, hasTitle);
    await expect(button).toHaveText('내 공개 프로필 보기');
    await select.selectOption(hasTitle ? 'bright' : '');
    for (const width of [1200, 640, 360]) {
      await page.setViewportSize({ width, height: 800 });
      const fieldRect = await select.boundingBox();
      const actionRect = await button.boundingBox();
      const bodyRect = await frame.locator('#goals-body').boundingBox();
      expect(actionRect.y - (fieldRect.y + fieldRect.height)).toBeGreaterThanOrEqual(12);
      expect(Math.abs(actionRect.x - fieldRect.x)).toBeLessThan(1);
      expect(actionRect.x + actionRect.width).toBeLessThanOrEqual(bodyRect.x + bodyRect.width + 1);
      expect(fieldRect.x + fieldRect.width).toBeLessThanOrEqual(bodyRect.x + bodyRect.width + 1);
    }
    await expect(select).toHaveValue(hasTitle ? 'bright' : '');
  }
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(select).toHaveCSS('display', 'inline-block');
  await expect(select).toHaveValue('bright');
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('leaves host canvas unchanged and measures boss headings in the drawing font', async () => {
  const measure = (page) => page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = '20px monospace';
    return ctx.measureText('Bulbasaur').width;
  });
  const hostWidth = await measure(page);
  const drawingFont = '20px "NeoDunggeunmo", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
  const expectedBossWidth = await page.evaluate(async (font) => {
    await document.fonts.load(font, 'THE JUDGMENT');
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = font;
    return ctx.measureText('THE JUDGMENT').width;
  }, drawingFont);
  const bossWidth = await frame.locator('canvas').evaluate((canvas) => {
    const ctx = canvas.getContext('2d');
    ctx.font = '20px monospace';
    return ctx.measureText('THE JUDGMENT').width;
  });
  expect(bossWidth).toBe(expectedBossWidth);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#pokemon')).toHaveText('Bulbasaur');
  expect(await measure(page)).toBe(hostWidth);
  expect(await frame.locator('canvas').evaluate((canvas, font) => {
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    return ctx.measureText('THE JUDGMENT').width;
  }, drawingFont)).toBe(expectedBossWidth);
  expect(errors).toEqual([]);
});

test('loads the supplied Korean font and centers menu icons across title and description', async () => {
  expect(await frame.locator('body').evaluate(async () => (await document.fonts.load('16px "NeoDunggeunmo"', '한글 ABC')).length)).toBe(1);
  await expect(frame.locator('body')).toHaveCSS('font-family', /^NeoDunggeunmo,/);
  const glyphHeight = await frame.locator('body').evaluate(() => {
    const context = document.createElement('canvas').getContext('2d');
    context.font = '16px "NeoDunggeunmo"';
    const metrics = context.measureText('한글 모부기 ABC');
    return metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  });
  expect(glyphHeight).toBeCloseTo(13, 0);
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `<style>
      .menu-item { display: grid; grid-template-columns: 30px 1fr; gap: 4px 8px; padding: 12px; width: 220px; text-shadow: 2px 2px 0 #0a1430; }
      .menu-item small { grid-column: 2; }
      .mi-ico { display: flex; width: 24px; height: 24px; }
    </style><button class="menu-item"><span class="mi-ico">●</span><strong>플레이</strong><small>던전 입장</small></button>
    <button class="menu-item"><span class="mi-ico">●</span><strong>뽑기</strong><small>여러 줄로 길게 표시되는 포켓몬과 색이 다른 포켓몬 설명</small></button>`);
  });
  const offsets = await frame.locator('.menu-item').evaluateAll((buttons) => buttons.map((button) => {
    const box = button.getBoundingClientRect();
    const icon = button.querySelector('.mi-ico').getBoundingClientRect();
    return Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2);
  }));
  expect(offsets).toHaveLength(2);
  expect(offsets.every((offset) => offset < 1)).toBe(true);
  await expect(frame.locator('.menu-item').first()).toHaveCSS('text-shadow', 'rgb(10, 20, 48) 2px 2px 0px');
  await expect(frame.locator('.menu-item small').first()).toHaveCSS('text-shadow', 'rgb(10, 20, 48) 2px 2px 0px');
});

test('centers Korean glyphs and counters across common control sizes', async () => {
  const offsets = await frame.locator('body').evaluate(() => {
    const context = document.createElement('canvas').getContext('2d');
    return [13, 14, 16, 22].flatMap((size) => ['600', '0', '풀', '전체', '최근 포획순'].map((text) => {
      context.font = `700 ${size}px "NeoDunggeunmo"`;
      const m = context.measureText(text);
      return {
        size, text,
        offset: (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent - m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) / 2,
      };
    }));
  });
  for (const sample of offsets) {
    expect(Math.abs(sample.offset), `${sample.size}px ${sample.text}`).toBeLessThan(0.9);
  }
});

test('centers direct and wrapped dex filter icons at the same height', async () => {
  await frame.locator('body').evaluate((body) => {
    const icon = `<img class="pix" width="12" height="12" alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12'%3E%3Ccircle cx='6' cy='6' r='6'/%3E%3C/svg%3E">`;
    body.insertAdjacentHTML('beforeend', `<style>
      .chip { border: 2px solid; padding: 4px 10px; }
      img.pix { vertical-align: middle; }
    </style><section id="scr-dex"><div id="dex-filters">
      <button class="chip">${icon} 색이 다른</button>
      <button class="chip">${icon} 즐겨찾기</button>
      <button class="chip"><span class="rarity-ball">${icon}</span> 전설</button>
      <button class="chip"><span class="rarity-ball">${icon}</span> 일반</button>
    </div></section>`);
  });
  const offsets = await frame.locator('#dex-filters .chip').evaluateAll((buttons) => buttons.map((button) => {
    const box = button.getBoundingClientRect();
    const icon = button.querySelector('img').getBoundingClientRect();
    return Math.abs(icon.top + icon.height / 2 - box.top - box.height / 2);
  }));
  expect(offsets).toHaveLength(4);
  expect(offsets.every((offset) => offset < 0.5)).toBe(true);
});

test('translates dex controls and protected nature and ability names without changing player names', async () => {
  await frame.locator('#dex-detail').evaluate((detail) => {
    detail.innerHTML = `<input placeholder="Search by name or number"><select><option value="grass">All types</option></select>
      <button>Rarity</button><button>Recently caught</button><button>Most played</button><button>Favorites</button>
      <button>Mark as favorite</button><span>Sort:</span><span>Sp. Atk</span><span>Defense</span><span>Sp. Def</span>
      <p>Hits harder with <b>physical moves</b></p>
      <div class="mon-extra">
        <div class="mx-row"><span>Nature</span><b translate="no">Rash</b><small>+Sp. Atk −Sp. Def</small></div>
        <div class="mx-row"><span>Ability</span><b translate="no">Overgrow</b></div>
        <p>+35% Grass-type damage at low HP (under 1/3).</p>
        <div class="mx-row"><span>TM</span><small>It has not learned any yet</small></div>
      </div><p>Single type: +20% damage with its Grass-type moves</p>
      <div class="player-name" translate="no">Rash</div>`;
  });
  const detail = frame.locator('#dex-detail');
  await expect(detail.locator('button')).toHaveText(['희귀도', '최근 포획순', '많이 사용한 순', '즐겨찾기', '즐겨찾기 추가']);
  await expect(detail.locator('input')).toHaveAttribute('placeholder', '이름 또는 도감 번호로 검색');
  await expect(detail.locator('option')).toHaveAttribute('value', 'grass');
  await expect(detail.locator('.mx-row > b')).toHaveText(['덜렁', '심록']);
  await expect(detail.locator('.mx-row > small').first()).toHaveText('+특수공격 −특수방어');
  await expect(detail.locator('.player-name')).toHaveText('Rash');
  await detail.locator('button').last().evaluate((button) => { button.textContent = '★ Favorite'; });
  await expect(detail.locator('button').last()).toHaveText('★ 즐겨찾기');
  await detail.locator('button').last().evaluate((button) => { button.textContent = 'Mark as favorite'; });
  await expect(detail.locator('button').last()).toHaveText('즐겨찾기 추가');
  expect(await detail.evaluate((element) => {
    const copy = element.cloneNode(true);
    copy.querySelector('.player-name').remove();
    return copy.textContent;
  })).not.toMatch(/[a-z]/i);
  await detail.locator('.mx-row > b').first().evaluate((node) => { node.textContent = 'Calm'; });
  await expect(detail.locator('.mx-row > b').first()).toHaveText('차분');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(detail.locator('.mx-row > b')).toHaveText(['Calm', 'Overgrow']);
  await expect(detail.locator('button').first()).toHaveText('Rarity');
});

test('gacha result cards translate natures and abilities without changing the hidden-ability marker', async () => {
  const pairs = [
    ['Bashful', 'Pickup', '수줍음 · 픽업'], ['Docile', 'Blaze', '온순 · 맹화'],
    ['Bashful', 'Anticipation', '수줍음 · 위험예지'], ['Jolly', 'Shed Skin', '명랑 · 탈피'],
    ['Lonely', 'Swarm', '외로움 · 벌레의알림'], ['Naive', 'Shed Skin', '천진난만 · 탈피'],
    ['Bashful', 'Inner Focus', '수줍음 · 정신력'], ['Lonely', 'Flower Gift', '외로움 · 플라워기프트'],
    ['Sassy', 'Levitate', '건방 · 부유'],
  ];
  await frame.locator('body').evaluate((body, pairs) => {
    const results = document.createElement('div');
    results.id = 'pull-results';
    results.innerHTML = pairs.map(([nature, ability]) =>
      `<div class="pcard"><div class="pmon" translate="no">${nature} · <span class="gold">${ability}</span></div></div>`).join('');
    body.append(results);
  }, pairs);
  const cards = frame.locator('#pull-results .pmon');
  await expect(cards).toHaveText(pairs.map(pair => pair[2]));
  await expect(cards.locator('span.gold')).toHaveCount(9);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(cards).toHaveText(pairs.map(([nature, ability]) => `${nature} · ${ability}`));
});

test('translates account notices and populated run summaries while preserving player tabs', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `<section id="scr-savenote"><div class="box" translate="no">
      <h2>The leaderboards have been reset</h2>
      <div id="savenote-body" translate="no"><p>We have adjusted the <b>Judgment of Arceus</b>: running away with maxed-out speed and poison no longer let you last forever.</p>
      <p>So everyone competes on equal terms, <b>all leaderboards start from scratch</b> (daily, weekly, monthly, yearly and all-time). Go for first place!</p></div>
      <button>Got it</button></div></section>
      <section id="scr-over"><div>Time 9 · Defeated 6 · recogidas 2</div><span>RUN SUMMARY</span>
      <div id="over-tabs"><button translate="no">Turtwig</button></div>
      <div id="over-sum"><p class="sub" translate="no">Turtwig · Lv. 4 · 1,592 damage in total</p>
      <table class="sum-moves"><tr><th>Damage</th><th>Per second</th></tr><tr><td>Psychic <small>Lv. 2</small></td><td>1,592</td></tr></table><p>No item.</p></div></section>`);
  });
  await expect(frame.locator('#scr-savenote h2')).toHaveText('순위표가 초기화되었습니다');
  await expect(frame.locator('#scr-savenote button')).toHaveText('확인');
  expect(await frame.locator('#savenote-body').innerText()).not.toMatch(/[a-z]/i);
  await expect(frame.locator('#over-sum > p').first()).toHaveText('모부기 · 레벨 4 · 총 피해량 1,592');
  await expect(frame.locator('#over-sum td').first()).toHaveText('사이코키네시스 레벨 2');
  await expect(frame.locator('#over-sum > p').last()).toHaveText('지닌 도구가 없습니다.');
  await expect(frame.locator('#over-tabs button')).toHaveText('Turtwig');
  await expect(frame.locator('#scr-over > div').first()).toHaveText('시간 보상 9 · 격파 보상 6 · 주운 코인 2');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#over-sum > p').first()).toHaveText('Turtwig · Lv. 4 · 1,592 damage in total');
  await expect(frame.locator('#scr-savenote button')).toHaveText('Got it');
});

test('leaves authentication pages untouched and preserves native registration forms', async () => {
  const auth = await context.newPage();
  await auth.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html lang="en"><body>
      <form><label>Name<input name="name" required></label>
        <label>Email<input name="email" type="email" required></label>
        <label>Password<input name="password" type="password" minlength="8" required></label>
        <button type="submit">Create account</button>
      </form><p id="result"></p>
      <script>document.querySelector('form').onsubmit = (event) => {
        event.preventDefault();
        document.querySelector('#result').textContent = 'Submitted';
      };</script>
    </body></html>` }));
  try {
    for (const url of [
      'https://pokesurvivor.com/game-auth?mode=login&embed=1',
      'https://pokesurvivor.com/ko/game-auth?mode=login',
      'https://www.pokesurvivor.com/game-auth?mode=google',
    ]) {
      await auth.goto(url);
      expect(await auth.evaluate(() => typeof globalThis.PSKO)).toBe('undefined');
      expect(await auth.evaluate(() => /\[native code\]/.test(window.alert.toString()))).toBe(true);
      await auth.locator('[name="name"]').fill('LocalTest');
      await auth.locator('[name="email"]').fill('local-test@example.com');
      await auth.locator('[name="password"]').fill('LocalTestOnly9!');
      await auth.getByRole('button', { name: 'Create account' }).click();
      await expect(auth.locator('#result')).toHaveText('Submitted');
    }
  } finally {
    await auth.close();
  }
});

test('translates ranking moderation controls while preserving protected player names', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `<section id="scr-rank">
      <button class="rk-rep rk-del" translate="no" title="Quitar marca (admin)"></button>
      <span translate="no">Fire</span></section>
      <section class="scr dim" translate="no"><div class="box"><h3>Quitar marca</h3>
      <p class="sub">Fire, Water · 12:34</p><div>
      <button data-a="one">Quitar de esta tabla</button>
      <button data-a="all">Quitar de todas las tablas</button>
      <button data-a="no">Cancelar</button></div></div></section>
      <div id="moderation-notices"><p>Marca quitada de esta tabla</p>
      <p>Marcas quitadas de todas las tablas</p><p>No se pudo quitar la marca (permission-denied)</p></div>
      <section class="scr dim" translate="no" id="protected-other-modal"><div class="box">
      <h3>Fire</h3><p>Water</p><div><button data-a="no">Fire</button></div></div></section>`);
  });
  const moderation = frame.locator('body > section.scr.dim').first();
  await expect(frame.locator('#scr-rank .rk-del')).toHaveAttribute('title', '기록 삭제(관리자)');
  await expect(moderation.locator('h3')).toHaveText('기록 삭제');
  await expect(moderation.locator('button')).toHaveText(['이 순위표에서 삭제', '모든 순위표에서 삭제', '취소']);
  await expect(moderation.locator('p')).toHaveText('Fire, Water · 12:34');
  await expect(frame.locator('#scr-rank > span')).toHaveText('Fire');
  await expect(frame.locator('#protected-other-modal h3')).toHaveText('Fire');
  await expect(frame.locator('#protected-other-modal button')).toHaveText('Fire');
  await expect(frame.locator('#moderation-notices p')).toHaveText([
    '이 순위표에서 기록을 삭제했습니다', '모든 순위표에서 기록을 삭제했습니다',
    '기록을 삭제하지 못했습니다(permission-denied)',
  ]);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(moderation.locator('h3')).toHaveText('Quitar marca');
  await expect(moderation.locator('button')).toHaveText(['Quitar de esta tabla', 'Quitar de todas las tablas', 'Cancelar']);
  await expect(frame.locator('#scr-rank .rk-del')).toHaveAttribute('title', 'Quitar marca (admin)');
});

test('translates pending-score and reward controls while preserving account identifiers', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `<section id="scr-mod"><div id="mod-list"><div translate="no">
      <div class="set-row"><div class="grow"><b>Preguntas sorpresa</b><small>Revisar el top 3</small></div>
        <select id="mod-qmode"><option value="medir">medir</option><option value="avisar">avisar</option><option value="ban">ban</option></select></div>
      <div class="set-row"><div class="grow"><b>Revisar el top 3</b></div>
        <select id="mod-hold"><option value="on">sí</option><option value="off">no</option></select></div>
      <div class="set-row"><div class="grow"><b>Prueba de juego</b></div>
        <select id="mod-qneed"><option value="medir">medir</option><option value="on">on</option></select></div>
      <p class="sub">2 marcas esperando</p><div id="mod-hold-list"><div class="rk-row mod-row hold">
        <span class="who"><b translate="no">Fire</b><small>Solo · Semana · Nv. 20 · 123 derrotados · daño a Arceus 456</small>
          <small class="mod-warn" translate="no">Fire-flag</small></span><span class="time">20:34</span>
        <span class="mod-acts"><button>Aprobar</button><button>Borrar marca</button></span></div></div>
      <div class="row"><input id="mod-nick" placeholder="Apodo" value="Fire"><button id="mod-find">Buscar</button></div>
      <div id="mod-acc"><div class="set-row"><div class="grow"><b class="gold">Water</b>
        <small>1.234 monedas · 2 tickets · 3 ×10 · 4 Pokémon · 1 shiny · Fire-uid</small></div><span id="mod-acc-ban"><button>Banear</button></span></div>
        <h3>Dar</h3><div class="keys"><span>MT</span><div id="mod-tms"><details class="mod-region" open>
          <summary>Elegir MT (2)<span></span></summary><div class="row"><input type="search" placeholder="Buscar">
          <button data-all="1">Todos</button><button data-all="0">Ninguno</button></div>
          <div class="mod-mons"><label><input type="checkbox"> Psíquico</label><label><input type="checkbox"> Rayo</label></div></details>
          <label><small>Cuántos de cada uno</small><input type="number" value="1"></label></div></div>
        <div class="row"><button id="mod-send">Dar ahora</button></div></div>
    </div></div></section>`);
  });
  await expect(frame.locator('#mod-qmode option')).toHaveText(['기록만 남기기', '경고하기', '차단하기']);
  await expect(frame.locator('#mod-qneed option')).toHaveText(['기록만 남기기', '켜기']);
  await expect(frame.locator('#mod-qneed').locator('..').locator('b')).toHaveText('플레이 확인');
  expect(await frame.locator('#mod-qmode option').evaluateAll(options => options.map(option => option.value)))
    .toEqual(['medir', 'avisar', 'ban']);
  await expect(frame.locator('#mod-list > div > p.sub')).toHaveText('검토 대기 중인 기록 2개');
  await expect(frame.locator('#mod-hold-list .who > b')).toHaveText('Fire');
  await expect(frame.locator('#mod-hold-list .mod-warn')).toHaveText('Fire-flag');
  await expect(frame.locator('#mod-hold-list .who > small').first()).toHaveText('솔로 · 주간 · 레벨 20 · 123 격파 · 아르세우스에게 준 피해 456');
  await expect(frame.locator('#mod-hold-list .mod-acts > button').first()).toHaveText('승인');
  await expect(frame.locator('#mod-nick')).toHaveValue('Fire');
  await expect(frame.locator('#mod-nick')).toHaveAttribute('placeholder', '닉네임');
  await expect(frame.locator('#mod-find')).toHaveText('검색');
  await expect(frame.locator('#mod-acc > .set-row b.gold')).toHaveText('Water');
  await expect(frame.locator('#mod-acc > .set-row .grow > small')).toHaveText('1.234코인 · 티켓 2개 · 10연속 티켓 3개 · 포켓몬 4마리 · 색이 다른 포켓몬 1마리 · Fire-uid');
  await expect(frame.locator('#mod-tms summary')).toHaveText('기술머신 선택 (2)');
  await expect(frame.locator('#mod-tms input[type="search"]')).toHaveAttribute('placeholder', '검색');
  await expect(frame.locator('#mod-tms .mod-mons label')).toHaveText([' 사이코키네시스', ' 10만볼트']);
  await expect(frame.locator('#mod-send')).toHaveText('지급하기');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#mod-qmode option')).toHaveText(['medir', 'avisar', 'ban']);
  await expect(frame.locator('#mod-qneed option')).toHaveText(['medir', 'on']);
  await expect(frame.locator('#mod-acc > .set-row .grow > small')).toHaveText('1.234 monedas · 2 tickets · 3 ×10 · 4 Pokémon · 1 shiny · Fire-uid');
  await expect(frame.locator('#mod-tms .mod-mons label')).toHaveText([' Psíquico', ' Rayo']);
});

test('translates reward confirmations without changing player names or Psychic type text', async () => {
  const pairs = [
    ['¿Dar a Fire: MT: Psychic, Tackle (×2 cada una)?', 'Fire · 기술머신 사이코키네시스, 몸통박치기 (각 2개) · 지급할까요?'],
    ['지급 확인 · Fire: MT: Psychic, Tackle (×2 cada una)', 'Fire · 기술머신 사이코키네시스, 몸통박치기 (각 2개) · 지급할까요?'],
    ['¿Dar a Fire: MT: 6 MT (×2 cada una), objetos: 6 objetos, skins: 6 skins, estelas: 6 estelas, marcos: 6 marcos?', 'Fire · 기술머신 6개 (각 2개), 도구 6개, 스킨 6개, 궤적 6개, 테두리 6개 · 지급할까요?'],
    ['¿Dar a Ash Pokémon: 100 monedas, 2 tickets, 1 ×10, MT: Psíquico, Placaje (×2 cada una), objetos: Restos (×3 cada una)?', 'Ash Pokémon · 코인 100개, 티켓 2장, 10연속 티켓 1장, 기술머신 사이코키네시스, 몸통박치기 (각 2개), 도구 먹다남은음식 (각 3개) · 지급할까요?'],
    ['¿Quitar a Ash: Pokémon, Fire: 2 Pokémon (y su shiny)?', 'Ash: Pokémon, Fire · 포켓몬 2마리와 색이 다른 모습 · 회수할까요?'],
    ['회수 확인 · Ash: Pokémon, Fire: 2 Pokémon (y su shiny)', 'Ash: Pokémon, Fire · 포켓몬 2마리와 색이 다른 모습 · 회수할까요?'],
  ];
  expect(await frame.locator('body').evaluate((_, pairs) => pairs.map(([input]) => globalThis.PSKO.translateRewardConfirmation(input)), pairs))
    .toEqual(pairs.map(([, output]) => output));
  expect(await frame.locator('body').evaluate(() => [globalThis.PSKO.translate('Psychic'), globalThis.PSKO.translateMove('Psychic')]))
    .toEqual(['에스퍼', '사이코키네시스']);
  const dialog = page.waitForEvent('dialog');
  const confirmation = frame.locator('body').evaluate((_, source) => confirm(source), pairs[0][0]);
  const shown = await dialog;
  expect(shown.message()).toBe(pairs[0][1]);
  await shown.dismiss();
  expect(await confirmation).toBe(false);
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  const disabledDialog = page.waitForEvent('dialog');
  const disabledConfirmation = frame.locator('body').evaluate((_, source) => confirm(source), pairs[0][0]);
  const disabledShown = await disabledDialog;
  expect(disabledShown.message()).toBe(pairs[0][0]);
  await disabledShown.dismiss();
  expect(await disabledConfirmation).toBe(false);
});

test('translates the extension compatibility notice while preserving unrelated protected content', async () => {
  await frame.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `<div translate="no" id="extension-notice"><div>
      <h1>PokéSurvivor</h1><p><b>A browser extension is not compatible with the game.</b></p>
      <p>Disable the extensions for this site (chrome://extensions) and reload the page to play.</p>
      <button>Reload</button><span>Fire</span></div></div>
      <div translate="no" id="other-protected-notice"><div><h1>PokéSurvivor</h1>
      <p><b>Fire</b></p><button>Reload</button></div></div>`);
  });
  await expect(frame.locator('#extension-notice b')).toHaveText('이 브라우저 확장 프로그램은 게임과 호환되지 않습니다.');
  await expect(frame.locator('#extension-notice p').last()).toHaveText('chrome://extensions에서 이 사이트의 확장 프로그램을 끄고 페이지를 새로고침해 주세요.');
  await expect(frame.locator('#extension-notice button')).toHaveText('새로고침');
  await expect(frame.locator('#extension-notice span')).toHaveText('Fire');
  await expect(frame.locator('#other-protected-notice b')).toHaveText('Fire');
  await expect(frame.locator('#other-protected-notice button')).toHaveText('Reload');
  await frame.locator('#extension-notice').evaluate((notice) => {
    notice.querySelector('b').textContent = 'Una extensión del navegador no es compatible con el juego.';
    notice.querySelectorAll('p')[1].textContent = 'Desactiva las extensiones de esta web (chrome://extensions) y recarga la página para jugar.';
    notice.querySelector('button').textContent = 'Recargar';
  });
  await expect(frame.locator('#extension-notice b')).toHaveText('이 브라우저 확장 프로그램은 게임과 호환되지 않습니다.');
  await expect(frame.locator('#extension-notice p').last()).toHaveText('chrome://extensions에서 이 사이트의 확장 프로그램을 끄고 페이지를 새로고침해 주세요.');
  await expect(frame.locator('#extension-notice button')).toHaveText('새로고침');
  await popup.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect(frame.locator('#extension-notice b')).toHaveText('Una extensión del navegador no es compatible con el juego.');
  await expect(frame.locator('#extension-notice button')).toHaveText('Recargar');
});
