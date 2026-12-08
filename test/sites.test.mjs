import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPrivate, siteEnabled, siteKey, siteStatus } from '../src/lib/sites.js';

test('siteKey saca www/m/amp', () => {
  assert.equal(siteKey('www.Reddit.com'), 'reddit.com');
  assert.equal(siteKey('m.youtube.com'), 'youtube.com');
  assert.equal(siteKey('amp.infobae.com'), 'infobae.com');
  assert.equal(siteKey('old.reddit.com'), 'old.reddit.com');
});

test('sitios privados', () => {
  for (const h of ['mail.google.com', 'docs.google.com', 'web.whatsapp.com', 'github.com', 'www.notion.so', 'webmail.empresa.com', 'homebanking.bancoejemplo.com.ar', 'onlinebanking.galicia.ar', 'nas.local', 'localhost'])
    assert.ok(isPrivate(h), h);
  for (const h of ['www.infobae.com', 'www.google.com', 'news.ycombinator.com', 'www.lanacion.com.ar'])
    assert.ok(!isPrivate(h), h);
});

test('dónde corre: de fábrica, «todos los sitios» y lo que elegiste a mano', () => {
  const base = { allSites: false, sites: {} };
  assert.ok(siteEnabled('x.com', base));
  assert.ok(siteEnabled('www.reddit.com', base));
  assert.ok(!siteEnabled('www.infobae.com', base));
  assert.ok(!siteEnabled('', base));
  // todos los sitios, menos los privados
  const all = { allSites: true, sites: {} };
  assert.ok(siteEnabled('www.infobae.com', all));
  assert.ok(!siteEnabled('mail.google.com', all));
  // a mano gana siempre
  const manual = { allSites: true, sites: { 'infobae.com': false, 'x.com': false, 'github.com': true } };
  assert.ok(!siteEnabled('www.infobae.com', manual));
  assert.ok(!siteEnabled('x.com', manual));
  assert.ok(siteEnabled('github.com', manual));
  assert.deepEqual(siteStatus('www.infobae.com', manual), { key: 'infobae.com', enabled: false, builtin: false, private: false, manual: true });
  assert.deepEqual(siteStatus('mail.google.com', base), { key: 'mail.google.com', enabled: false, builtin: false, private: true, manual: false });
});
