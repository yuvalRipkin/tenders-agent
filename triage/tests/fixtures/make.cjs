// Makes the PDFs of this folder from the HTML files, with Chrome: node make.cjs, with Playwright installed
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const name of ['booklet', 'answers']) {
    await page.goto(pathToFileURL(path.join(__dirname, `${name}.html`)).href);
    // A picture made of points, as a scanner makes one.
    await page.evaluate(async () => {
      const image = document.querySelector('#scan');
      if (!image) return;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 800 });
      canvas.getContext('2d').drawImage(image, 0, 0);
      image.src = canvas.toDataURL('image/png');
      await image.decode();
    });
    await page.pdf({ path: path.join(__dirname, `${name}.pdf`), format: 'A4' });
  }
  await browser.close();
}

void main();
