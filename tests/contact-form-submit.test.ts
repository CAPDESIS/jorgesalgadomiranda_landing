import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../assets/js/email-validation.js';

// Runs the real contact-form controller from index.html (not a copy) against
// happy-dom with a fetch mock, so a double-submit regression fails here.

const ROOT = join(import.meta.dir, '..');
const START = '// ============ CONTACT FORM';
const END = '// ============ ATTRIBUTION SIGNATURE';

function loadContactController(): string {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const start = html.indexOf(START);
  const end = html.indexOf(END);
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('contact form controller markers not found in index.html');
  }
  return html.slice(start, end);
}

function extractFormMarkup(): string {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const match = html.match(/<form class="contact-form" id="contact-form"[\s\S]*?<\/form>/);
  if (!match) throw new Error('contact-form markup not found in index.html');
  return match[0];
}

const CONTROLLER = loadContactController();
const FORM_MARKUP = extractFormMarkup();

type Deferred = {
  promise: Promise<Response>;
  resolve: (res: Response) => void;
  reject: (err: unknown) => void;
  init?: RequestInit;
};

function deferred(init?: RequestInit): Deferred {
  let resolve!: (res: Response) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject, init };
}

function okResponse(): Response {
  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const originalFetch = globalThis.fetch;
let fetchCalls: Deferred[] = [];

function mountFormAndController(): HTMLFormElement {
  document.body.innerHTML = FORM_MARKUP;
  // Controller is an inline script in index.html; it only reads the DOM and
  // window.JSMEmailValidation (loaded above from assets/js/email-validation.js).
  new Function(CONTROLLER)();
  const form = document.getElementById('contact-form') as HTMLFormElement;
  fillValidFields(form);
  return form;
}

function fillValidFields(form: HTMLFormElement): void {
  (form.querySelector('#cf-name') as HTMLInputElement).value = 'Persona Prueba';
  (form.querySelector('#cf-email') as HTMLInputElement).value = 'persona@empresa.mx';
  (form.querySelector('#cf-message') as HTMLTextAreaElement).value = 'Hola, quisiera una cotizacion.';
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  fetchCalls = [];
  (globalThis as any).fetch = (_url: unknown, init?: RequestInit) => {
    const d = deferred(init);
    fetchCalls.push(d);
    return d.promise;
  };
});

afterEach(() => {
  (globalThis as any).fetch = originalFetch;
  document.body.innerHTML = '';
});

describe('contact form in-flight guard (index.html)', () => {
  test('repeated submits while a request is in flight send exactly one POST', async () => {
    const form = mountFormAndController();

    submit(form);
    submit(form);
    submit(form);
    await flush();

    expect(fetchCalls.length).toBe(1);

    fetchCalls[0].resolve(okResponse());
    await flush();
    await flush();
  });

  test('button stays disabled while in flight and is restored after success', async () => {
    const form = mountFormAndController();
    const btn = form.querySelector('#cf-submit') as HTMLButtonElement;

    submit(form);
    await flush();
    expect(btn.disabled).toBe(true);

    submit(form);
    await flush();
    expect(fetchCalls.length).toBe(1);

    fetchCalls[0].resolve(okResponse());
    await flush();
    await flush();
    expect(btn.disabled).toBe(false);
  });

  test('a retry is allowed after the first request completes successfully', async () => {
    const form = mountFormAndController();

    submit(form);
    await flush();
    fetchCalls[0].resolve(okResponse());
    await flush();
    await flush();

    // A successful send calls form.reset(), so refill the fields before retrying.
    fillValidFields(form);
    (form.querySelector('#cf-message') as HTMLTextAreaElement).value = 'Segundo mensaje de prueba.';
    submit(form);
    await flush();

    expect(fetchCalls.length).toBe(2);
    fetchCalls[1].resolve(okResponse());
    await flush();
    await flush();
  });

  test('a retry is allowed after the first request fails with a network error', async () => {
    const form = mountFormAndController();

    submit(form);
    await flush();
    fetchCalls[0].reject(new TypeError('network down'));
    await flush();
    await flush();

    const btn = form.querySelector('#cf-submit') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);

    submit(form);
    await flush();
    expect(fetchCalls.length).toBe(2);
    fetchCalls[1].resolve(okResponse());
    await flush();
    await flush();
  });

  test('a submit that fails validation does not lock the form', async () => {
    const form = mountFormAndController();
    (form.querySelector('#cf-message') as HTMLTextAreaElement).value = 'corto';

    submit(form);
    await flush();
    expect(fetchCalls.length).toBe(0);

    (form.querySelector('#cf-message') as HTMLTextAreaElement).value = 'Ahora si es un mensaje valido.';
    submit(form);
    await flush();
    expect(fetchCalls.length).toBe(1);
    fetchCalls[0].resolve(okResponse());
    await flush();
    await flush();
  });

  test('form markup declares method="POST" and action="/api/contact.php" (#111)', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const tagMatch = html.match(/<form[^>]*id="contact-form"[^>]*>/);
    expect(tagMatch).not.toBeNull();
    expect(tagMatch![0]).toMatch(/\bmethod="POST"/i);
    expect(tagMatch![0]).toContain('action="/api/contact.php"');
  });

  test('empty or short name blocks fetch and sets form.err.name (#111)', async () => {
    const prevI18n = (window as any).__I18N__;
    const prevLang = document.documentElement.dataset.lang;
    document.documentElement.dataset.lang = 'es';
    (window as any).__I18N__ = {
      es: {
        'form.err.name': 'Ingresa tu nombre (de 2 a 80 caracteres).',
      },
    };
    try {
      const form = mountFormAndController();
      (form.querySelector('#cf-name') as HTMLInputElement).value = 'A';

      submit(form);
      await flush();
      expect(fetchCalls.length).toBe(0);
      const status = form.querySelector('#cf-status') as HTMLElement;
      expect(status.dataset.state).toBe('error');
      expect(status.textContent).toBe('Ingresa tu nombre (de 2 a 80 caracteres).');
    } finally {
      (window as any).__I18N__ = prevI18n;
      if (prevLang === undefined) delete document.documentElement.dataset.lang;
      else document.documentElement.dataset.lang = prevLang;
    }
  });

  test('maps 429 and 400 validation responses to specific error keys (#111)', async () => {
    const prevI18n = (window as any).__I18N__;
    const prevLang = document.documentElement.dataset.lang;
    document.documentElement.dataset.lang = 'es';
    (window as any).__I18N__ = {
      es: {
        'form.err.name': 'Ingresa tu nombre (de 2 a 80 caracteres).',
        'form.err.ratelimit': 'Demasiados intentos por ahora. Espera un minuto e intenta de nuevo.',
        'form.err.validation': 'Revisa tus datos e intenta de nuevo.',
      },
    };
    try {
      const form = mountFormAndController();
      const status = form.querySelector('#cf-status') as HTMLElement;

      submit(form);
      await flush();
      fetchCalls[0].resolve(new Response(JSON.stringify({ success: false, message: 'Too many requests' }), { status: 429 }));
      await flush();
      await flush();
      expect(status.textContent).toBe('Demasiados intentos por ahora. Espera un minuto e intenta de nuevo.');

      submit(form);
      await flush();
      fetchCalls[1].resolve(new Response(JSON.stringify({ success: false, message: 'Invalid name' }), { status: 400 }));
      await flush();
      await flush();
      expect(status.textContent).toBe('Ingresa tu nombre (de 2 a 80 caracteres).');

      submit(form);
      await flush();
      fetchCalls[2].resolve(new Response(JSON.stringify({ success: false, message: 'Invalid topic' }), { status: 400 }));
      await flush();
      await flush();
      expect(status.textContent).toBe('Revisa tus datos e intenta de nuevo.');
    } finally {
      (window as any).__I18N__ = prevI18n;
      if (prevLang === undefined) delete document.documentElement.dataset.lang;
      else document.documentElement.dataset.lang = prevLang;
    }
  });

  test('turnstileToken resets widget on retry and settles on error-callback without hanging (#87)', async () => {
    const meta = document.createElement('meta');
    meta.name = 'jsm-turnstile-site-key';
    meta.content = 'site_key_test';
    document.head.appendChild(meta);

    const prevTurnstile = (window as any).turnstile;
    let renderCalls = 0;
    let executeCalls = 0;
    let resetCalls = 0;
    let callbacks: any = null;
    const tokens = ['tok_1', 'tok_2'];
    (window as any).turnstile = {
      render(_sel: string, opts: any) {
        renderCalls += 1;
        callbacks = opts;
        return 'widget_1';
      },
      reset(_id: string) {
        resetCalls += 1;
      },
      execute(_id: string) {
        executeCalls += 1;
        if (executeCalls <= 2) {
          callbacks.callback(tokens[executeCalls - 1]);
        } else {
          callbacks['error-callback']();
        }
      },
    };

    try {
      const form = mountFormAndController();
      const btn = form.querySelector('#cf-submit') as HTMLButtonElement;

      // 1st submit: gets tok_1, fails 503, button re-enables.
      submit(form);
      await flush();
      await flush();
      expect(fetchCalls.length).toBe(1);
      expect(renderCalls).toBe(1);
      expect(resetCalls).toBe(0);
      expect((fetchCalls[0].init?.body as FormData).get('cf-turnstile-response')).toBe('tok_1');
      fetchCalls[0].resolve(new Response(JSON.stringify({ success: false }), { status: 503 }));
      await flush();
      await flush();
      expect(btn.disabled).toBe(false);

      // 2nd submit: resets existing widget, gets fresh tok_2, succeeds 200, never hangs!
      submit(form);
      await flush();
      await flush();
      expect(fetchCalls.length).toBe(2);
      expect(renderCalls).toBe(1);
      expect(resetCalls).toBe(1);
      expect((fetchCalls[1].init?.body as FormData).get('cf-turnstile-response')).toBe('tok_2');
      fetchCalls[1].resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
      await flush();
      await flush();
      expect(btn.disabled).toBe(false);

      // 3rd submit: refill after HTTP 200 reset; error-callback clears widget id and settles without locking button.
      fillValidFields(form);
      submit(form);
      await flush();
      await flush();
      expect(fetchCalls.length).toBe(3);
      expect((fetchCalls[2].init?.body as FormData).get('cf-turnstile-response')).toBeNull();
      fetchCalls[2].resolve(new Response(JSON.stringify({ success: false }), { status: 403 }));
      await flush();
      await flush();
      expect(btn.disabled).toBe(false);
    } finally {
      meta.remove();
      (window as any).turnstile = prevTurnstile;
    }
  });
});
