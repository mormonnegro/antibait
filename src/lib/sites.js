// En qué sitios corre Antibait. Como un bloqueador de anuncios: viene prendido en las redes
// que más ragebait traen y en cualquier otro sitio lo prendés desde el popup. Con «todos los
// sitios» corre en todos, menos los privados (mail, documentos, bancos, chats…), donde lo que
// hay en la página no debería salir hacia Jev.

export const BUILTIN = {
  'x.com': 'X',
  'twitter.com': 'X',
  'reddit.com': 'Reddit',
  'youtube.com': 'YouTube',
};

const PRIVATE_HOSTS = new Set([
  'mail.google.com', 'docs.google.com', 'drive.google.com', 'sheets.google.com', 'slides.google.com',
  'calendar.google.com', 'meet.google.com', 'accounts.google.com', 'myaccount.google.com', 'photos.google.com',
  'keep.google.com', 'contacts.google.com', 'messages.google.com', 'chat.google.com', 'gemini.google.com',
  'outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'teams.microsoft.com', 'onedrive.live.com',
  'mail.yahoo.com', 'mail.proton.me', 'app.proton.me', 'icloud.com', 'www.icloud.com',
  'web.whatsapp.com', 'web.telegram.org', 'app.slack.com', 'discord.com', 'www.messenger.com',
  'notion.so', 'www.notion.so', 'app.asana.com', 'trello.com', 'linear.app', 'figma.com', 'www.figma.com',
  'github.com', 'gitlab.com', 'bitbucket.org', 'chatgpt.com', 'claude.ai', 'chat.openai.com',
  'dashboard.stripe.com', 'paypal.com', 'www.paypal.com', 'mercadopago.com.ar', 'www.mercadopago.com.ar',
  'localhost', '127.0.0.1',
]);
const PRIVATE_PATTERNS = [
  /^(mail|webmail|correo|login|signin|auth|sso|id|accounts?|admin|intranet|portal|vpn)\./i,
  /(^|\.)(bank|banco|homebanking|onlinebanking)[a-z-]*\./i,
  /\.(internal|local|corp|lan)$/i,
];

// "www.youtube.com" → "youtube.com"; "m.facebook.com" → "facebook.com"
export function siteKey(host = '') {
  return host.toLowerCase().replace(/^(www|m|mobile|amp)\./, '');
}

export function isPrivate(host = '') {
  const h = host.toLowerCase();
  return PRIVATE_HOSTS.has(h) || PRIVATE_HOSTS.has(siteKey(h)) || PRIVATE_PATTERNS.some((re) => re.test(h));
}

export function siteEnabled(host, settings) {
  if (!host) return false;
  const key = siteKey(host);
  const manual = settings?.sites?.[key];
  if (manual != null) return manual;
  if (BUILTIN[key]) return true;
  if (isPrivate(host)) return false;
  return !!settings?.allSites;
}

// Para el popup: por qué está prendido o apagado en este sitio.
export function siteStatus(host, settings) {
  const key = siteKey(host);
  const manual = settings?.sites?.[key];
  return {
    key,
    enabled: siteEnabled(host, settings),
    builtin: !!BUILTIN[key],
    private: isPrivate(host),
    manual: manual != null,
  };
}
