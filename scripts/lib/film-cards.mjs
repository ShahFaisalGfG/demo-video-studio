// Text of cards and headlines as pictures with a clear background, which the compositor places, fades in, and grows.

import path from 'node:path';

const ROOM = 40;

/**
 * Draw every element of `html` that has a `data-part`, larger than it is shown, and return them as layers in their order.
 * The part `line` becomes a plain rectangle, which can draw itself.
 */
export async function textLayers(browser, html, size, folder, name) {
  const density = 1.5;
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: density });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const parts = await page.evaluate(() => [...document.querySelectorAll('[data-part]')].map((part) => {
      const { x, y, width, height } = part.getBoundingClientRect();
      return { part: part.dataset.part, x, y, width, height, color: getComputedStyle(part).backgroundColor };
    }));
    const layers = [];
    for (const { part, x, y, width, height, color } of parts) {
      if (part === 'line') {
        layers.push({ x, y, width, height, fill: color });
        continue;
      }
      // Whole pixels at the drawn density, with room for shadows.
      const box = { x: Math.max(0, Math.floor(x) - ROOM), y: Math.max(0, Math.floor(y) - ROOM) };
      box.width = Math.min(size.width, Math.ceil(x + width) + ROOM) - box.x;
      box.height = Math.min(size.height, Math.ceil(y + height) + ROOM) - box.y;
      await page.evaluate((shown) => {
        for (const other of document.querySelectorAll('[data-part]')) other.style.visibility = other.dataset.part === shown ? 'visible' : 'hidden';
      }, part);
      const file = path.join(folder, `${name}-${part}.png`);
      await page.screenshot({ path: file, clip: box, omitBackground: true });
      layers.push({ ...box, file });
    }
    return layers;
  } finally {
    await page.close();
  }
}
