// AQU-2799: the Chrome-printed right-to-left fixtures (chrome-*.pdf), printed by
// Playwright's Chromium (Skia, as Chrome's "Save as PDF") from the pages here.
// usage: node make-pdfs.mjs (from a checkout with @playwright/test installed)
import { chromium } from "@playwright/test"

const here = new URL("./", import.meta.url).pathname
const out = new URL("../", import.meta.url).pathname
const pages = ["chrome-arabic-typeset", "chrome-arabic-vowels", "chrome-hebrew", "chrome-mixed"]
const tagged = new Set(["chrome-arabic-typeset", "chrome-mixed"])
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage()
for (const name of pages) {
  await page.goto(`file://${here}${name}.html`)
  await page.evaluate(() => document.fonts.ready)
  await page.pdf({ path: `${out}${name}.pdf`, preferCSSPageSize: true })
  if (tagged.has(name)) await page.pdf({ path: `${out}${name}-tagged.pdf`, preferCSSPageSize: true, tagged: true })
}
await browser.close()
