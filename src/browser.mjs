import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';

const INIT = fileURLToPath(new URL('./inpage/init.js', import.meta.url));

export async function openBrowser({ headless = true } = {}) {
  return chromium.launch({ headless });
}

export async function openSession(browser, { agent, proxy = null, throttle = true }) {
  const device = devices['Pixel 7'];
  const context = await browser.newContext({
    ...device,
    userAgent: `${device.userAgent} (${agent.suffix})`,
    ...(proxy && { proxy: { server: proxy.server, username: proxy.username, password: proxy.password } }),
  });
  if (existsSync(INIT)) await context.addInitScript({ path: INIT });
  const page = await context.newPage();
  if (throttle) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  return { context, page, close: () => context.close() };
}

export function proxyFor(site, { proxy, proxyFallback, proxyCountries } = {}) {
  const countries = typeof proxyCountries === 'string' ? proxyCountries.split(',') : proxyCountries ?? [];
  const tagged = Boolean(proxy?.includes('{country}'));
  const served = countries.length === 0 || countries.includes(site.country);
  // A {country} proxy cannot serve a site whose country is not known.
  const primary = Boolean(proxy) && served && (!tagged || Boolean(site.country));
  const url = primary ? proxy.replaceAll('{country}', site.country) : proxyFallback;
  if (!url) return null;
  const u = new URL(url);
  return {
    server: `${u.protocol}//${u.host}`,
    username: decodeURIComponent(u.username) || undefined,
    password: decodeURIComponent(u.password) || undefined,
    country: primary && tagged ? site.country : null,
  };
}
