// Shared accessible shell controller for auxiliary pages (legal/*.html and 404.html).
// Handles persisted light/dark theme toggling on all aux pages, and wires the
// cookie consent banner only when the page includes #cookie-banner (legal/*.html).
function initAuxShell(doc, win) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const w = win || (typeof window !== 'undefined' ? window : null);
  if (!d || !w) return;

  const safeGet = (key) => {
    try { return w.localStorage.getItem(key); } catch (_) { return null; }
  };
  const safeSet = (key, value) => {
    try { w.localStorage.setItem(key, value); } catch (_) { /* storage unavailable */ }
  };

  const root = d.documentElement;
  const preferredTheme = () => {
    const saved = safeGet('theme');
    if (saved === 'light' || saved === 'dark') return saved;
    if (typeof w.matchMedia === 'function' && w.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  };

  const themeBtn = d.getElementById('theme-toggle');
  const applyTheme = (theme) => {
    const next = theme === 'light' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    if (themeBtn) {
      const isLight = next === 'light';
      themeBtn.setAttribute('aria-pressed', String(isLight));
      themeBtn.setAttribute('aria-label', isLight ? 'Switch to dark mode' : 'Switch to light mode');
      themeBtn.textContent = isLight ? 'Dark' : 'Light';
    }
  };

  applyTheme(preferredTheme());
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'light' ? 'dark' : 'light';
      applyTheme(next);
      safeSet('theme', next);
    });
  }

  const banner = d.getElementById('cookie-banner');
  const CB = w.JSMCookieBanner;
  if (!banner || !CB) return;

  const contract = w.__jsmConsent || CB.createFallbackContract();
  const prefs = d.getElementById('cookie-prefs');
  const configureBtn = d.getElementById('cookie-configure');

  const syncCheckboxes = (record) => {
    const names = ['posthog', 'umami', 'cloudflare'];
    for (const name of names) {
      const box = banner.querySelector('[data-cookie-provider="' + name + '"]');
      if (!box) continue;
      if (record && record.providers && typeof record.providers[name] === 'boolean') {
        box.checked = record.providers[name];
      } else {
        box.checked = !!(record && record.accepted);
      }
    }
  };

  const hideBanner = () => {
    banner.classList.remove('is-visible');
    banner.setAttribute('aria-hidden', 'true');
    if (prefs) prefs.setAttribute('hidden', '');
    if (configureBtn) configureBtn.setAttribute('aria-expanded', 'false');
  };

  const showBanner = () => {
    syncCheckboxes(contract.read());
    banner.classList.add('is-visible');
    banner.setAttribute('aria-hidden', 'false');
  };

  const dispatchConsent = (accepted, providers) => {
    try {
      const detail = { accepted: !!accepted };
      if (providers) detail.providers = providers;
      w.dispatchEvent(new CustomEvent('jsm-cookie-consent', { detail }));
    } catch (_) { /* ignore */ }
  };

  const saveConsent = (accepted, providers) => {
    CB.persist(w.localStorage, contract, accepted, Date.now(), providers);
    dispatchConsent(accepted, providers);
    hideBanner();
  };

  const acceptBtn = banner.querySelector('[data-cookie-action="accept"]');
  const rejectBtn = banner.querySelector('[data-cookie-action="reject"]');
  const saveBtn = banner.querySelector('[data-cookie-action="save"]');

  if (acceptBtn) {
    acceptBtn.addEventListener('click', () => {
      saveConsent(true, { posthog: true, umami: true, cloudflare: true });
    });
  }
  if (rejectBtn) {
    rejectBtn.addEventListener('click', () => {
      saveConsent(false, { posthog: false, umami: false, cloudflare: false });
    });
  }
  if (configureBtn && prefs) {
    configureBtn.addEventListener('click', () => {
      const open = prefs.hasAttribute('hidden');
      if (open) {
        prefs.removeAttribute('hidden');
      } else {
        prefs.setAttribute('hidden', '');
      }
      configureBtn.setAttribute('aria-expanded', String(open));
    });
  }
  if (saveBtn) {
    saveBtn.addEventListener('click', () => {
      const providers = CB.collectProviders(banner);
      const anyOn = !!(providers.posthog || providers.umami || providers.cloudflare);
      saveConsent(anyOn, providers);
    });
  }

  const triggers = d.querySelectorAll('[data-open-cookie-banner]');
  for (const trigger of triggers) {
    trigger.addEventListener('click', () => {
      showBanner();
    });
  }

  if (!contract.read()) {
    showBanner();
  }
}

const JSMAuxShell = { initAuxShell };
if (typeof window !== 'undefined') window.JSMAuxShell = JSMAuxShell;
if (typeof module !== 'undefined' && module.exports) module.exports = JSMAuxShell;

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.getElementById('theme-toggle') || document.getElementById('cookie-banner')) {
    initAuxShell(document, window);
  }
}
