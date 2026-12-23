import { describe, expect, test, beforeEach } from 'bun:test';
import JSMCookieBanner from '../assets/js/cookie-banner.js';
import { initAuxShell } from '../assets/js/aux-shell.js';

function renderLegalDom() {
  document.documentElement.removeAttribute('data-theme');
  document.body.innerHTML = `
    <button type="button" id="theme-toggle" aria-pressed="false" aria-label="Switch to light mode">Light</button>
    <button type="button" data-open-cookie-banner>Cookie settings</button>
    <div class="aux-cookie-banner" id="cookie-banner" aria-hidden="true">
      <button type="button" data-cookie-action="accept">Accept all</button>
      <button type="button" data-cookie-action="reject">Essentials only</button>
      <button type="button" id="cookie-configure" aria-expanded="false" aria-controls="cookie-prefs">Configure</button>
      <div id="cookie-prefs" hidden>
        <input type="checkbox" data-cookie-provider="posthog" />
        <input type="checkbox" data-cookie-provider="umami" />
        <input type="checkbox" data-cookie-provider="cloudflare" />
        <button type="button" data-cookie-action="save">Save choice</button>
      </div>
    </div>
  `;
}

describe('aux-shell theme toggle', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '<button type="button" id="theme-toggle" aria-pressed="false">Light</button>';
    document.documentElement.removeAttribute('data-theme');
    (window as any).JSMCookieBanner = undefined;
    (window as any).__jsmConsent = undefined;
  });

  test('defaults to dark when nothing stored and prefers-color-scheme is not light', () => {
    const fakeWin = Object.create(window, {
      matchMedia: { value: () => ({ matches: false }) },
      localStorage: { value: localStorage },
    });
    initAuxShell(document, fakeWin);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    const btn = document.getElementById('theme-toggle')!;
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.textContent).toBe('Light');
  });

  test('respects prefers-color-scheme light when no saved preference', () => {
    const fakeWin = Object.create(window, {
      matchMedia: { value: () => ({ matches: true }) },
      localStorage: { value: localStorage },
    });
    initAuxShell(document, fakeWin);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.getElementById('theme-toggle')!.getAttribute('aria-pressed')).toBe('true');
  });

  test('reads saved theme, toggles on click, and persists to localStorage', () => {
    localStorage.setItem('theme', 'light');
    initAuxShell(document, window);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    const btn = document.getElementById('theme-toggle')!;
    btn.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('theme')).toBe('light');
  });

  test('handles throwing localStorage gracefully', () => {
    const brokenStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    const fakeWin = Object.create(window, {
      matchMedia: { value: () => ({ matches: false }) },
      localStorage: { value: brokenStorage },
    });
    initAuxShell(document, fakeWin);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(() => document.getElementById('theme-toggle')!.click()).not.toThrow();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  test('works on 404 surface without cookie banner', () => {
    const fakeWin = Object.create(window, {
      matchMedia: { value: () => ({ matches: false }) },
      localStorage: { value: localStorage },
    });
    initAuxShell(document, fakeWin);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    document.getElementById('theme-toggle')!.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
});

describe('aux-shell cookie banner', () => {
  beforeEach(() => {
    localStorage.clear();
    renderLegalDom();
    (window as any).JSMCookieBanner = JSMCookieBanner;
    (window as any).__jsmConsent = undefined;
  });

  test('auto-shows when no prior consent and accept-all persists + dispatches event', () => {
    let seen: any = null;
    const onConsent = (ev: Event) => { seen = (ev as CustomEvent).detail; };
    window.addEventListener('jsm-cookie-consent', onConsent);
    try {
      initAuxShell(document, window);
      const banner = document.getElementById('cookie-banner')!;
      expect(banner.classList.contains('is-visible')).toBe(true);
      expect(banner.getAttribute('aria-hidden')).toBe('false');

      (banner.querySelector('[data-cookie-action="accept"]') as HTMLButtonElement).click();
      expect(banner.classList.contains('is-visible')).toBe(false);
      expect(banner.getAttribute('aria-hidden')).toBe('true');
      const stored = JSON.parse(localStorage.getItem('jsm-cookie-consent')!);
      expect(stored.accepted).toBe(true);
      expect(stored.providers).toEqual({ posthog: true, umami: true, cloudflare: true });
      expect(seen).toEqual({ accepted: true, providers: { posthog: true, umami: true, cloudflare: true } });
    } finally {
      window.removeEventListener('jsm-cookie-consent', onConsent);
    }
  });

  test('reject persists essentials-only and hides banner', () => {
    initAuxShell(document, window);
    const banner = document.getElementById('cookie-banner')!;
    (banner.querySelector('[data-cookie-action="reject"]') as HTMLButtonElement).click();
    const stored = JSON.parse(localStorage.getItem('jsm-cookie-consent')!);
    expect(stored.accepted).toBe(false);
    expect(stored.providers).toEqual({ posthog: false, umami: false, cloudflare: false });
    expect(banner.classList.contains('is-visible')).toBe(false);
  });

  test('configure toggles preferences and save stores granular choices; trigger reopens synced', () => {
    initAuxShell(document, window);
    const banner = document.getElementById('cookie-banner')!;
    const configure = document.getElementById('cookie-configure')!;
    const prefs = document.getElementById('cookie-prefs')!;

    configure.click();
    expect(prefs.hasAttribute('hidden')).toBe(false);
    expect(configure.getAttribute('aria-expanded')).toBe('true');

    const umami = banner.querySelector('[data-cookie-provider="umami"]') as HTMLInputElement;
    const posthog = banner.querySelector('[data-cookie-provider="posthog"]') as HTMLInputElement;
    umami.checked = true;
    posthog.checked = false;
    (banner.querySelector('[data-cookie-action="save"]') as HTMLButtonElement).click();

    const stored = JSON.parse(localStorage.getItem('jsm-cookie-consent')!);
    expect(stored.accepted).toBe(true);
    expect(stored.providers).toEqual({ posthog: false, umami: true, cloudflare: false });
    expect(prefs.hasAttribute('hidden')).toBe(true);
    expect(configure.getAttribute('aria-expanded')).toBe('false');

    // Reopen via footer trigger and confirm checkbox syncs to stored consent.
    umami.checked = false;
    (document.querySelector('[data-open-cookie-banner]') as HTMLButtonElement).click();
    expect(banner.classList.contains('is-visible')).toBe(true);
    expect(umami.checked).toBe(true);
    expect(posthog.checked).toBe(false);

    // Toggle configure closed as well.
    configure.click();
    configure.click();
    expect(prefs.hasAttribute('hidden')).toBe(true);
  });

  test('stays hidden on load when valid consent already exists and syncs legacy record', () => {
    localStorage.setItem(
      'jsm-cookie-consent',
      JSON.stringify({ accepted: true, timestamp: Date.now(), version: 1 })
    );
    initAuxShell(document, window);
    const banner = document.getElementById('cookie-banner')!;
    expect(banner.classList.contains('is-visible')).toBe(false);
    (document.querySelector('[data-open-cookie-banner]') as HTMLButtonElement).click();
    expect((banner.querySelector('[data-cookie-provider="posthog"]') as HTMLInputElement).checked).toBe(true);
  });
});
