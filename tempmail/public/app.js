const $ = (id) => document.getElementById(id);

const state = { addresses: [], messages: [], etags: {}, route: {}, open: null, loaded: false };

// --- helpers -------------------------------------------------------------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 2600);
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error('No internet connection.'), { offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (data.error === 'setup' || (res.status === 401 && data.error === 'login')) showGate(data);
  throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status });
}

async function copy(text, message = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    toast("Couldn't copy. Press and hold the text instead.");
  }
}

function shortDate(iso) {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(!sameYear && { year: 'numeric' }) });
}

const size = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);
const sender = (from) => from?.name || from?.address || 'Unknown sender';
const byId = (id) => state.addresses.find((a) => a.id === id);

// --- log in --------------------------------------------------------------

function showGate({ error, problem } = {}) {
  $('app').hidden = true;
  $('gate').hidden = false;
  const setup = error === 'setup';
  $('login').hidden = setup;
  $('setup').hidden = !setup;
  if (setup) {
    $('setup-text').textContent =
      problem === 'short' ? 'The password on Netlify is too short. Use at least 8 characters.' : 'Without a password anyone could read your mail, so TempMail stays closed until you add one.';
  } else if (matchMedia('(hover: hover)').matches) $('password').focus();
}

function showPassword(on) {
  $('password').type = on ? 'text' : 'password';
  $('show-password').textContent = on ? 'Hide' : 'Show';
  $('show-password').setAttribute('aria-pressed', String(on));
}
$('show-password').addEventListener('click', () => showPassword($('password').type === 'password'));

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('login').querySelector('.primary');
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    await api('POST', 'login', { password: $('password').value });
    $('password').value = '';
    showPassword(false);
    await start();
  } catch (error) {
    $('login-error').textContent = error.message === 'setup' ? '' : error.message;
  } finally {
    button.disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  await api('POST', 'logout', {}).catch(() => {});
  location.hash = '';
  location.reload();
});

// --- routes: #/addresses, #/all, #/a/<address>, and /<address>/<mail> behind it ---

function readRoute() {
  const [first, ...rest] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (first === 'all') return { view: 'all', address: null, mailAddress: rest[0], mail: rest[1] };
  if (first === 'a' && byId(rest[0])) return { view: 'address', address: rest[0], mailAddress: rest[0], mail: rest[1] };
  const latest = state.addresses[0]?.id ?? null;
  return { view: latest ? 'address' : 'none', address: latest, addresses: first === 'addresses' };
}

const listHash = () => (state.route.view === 'all' ? '#/all' : `#/a/${state.route.address}`);
const mailHash = (m) => (state.route.view === 'all' ? `#/all/${m.addressId}/${m.id}` : `#/a/${m.addressId}/${m.id}`);

function navigate() {
  const before = state.route;
  state.route = readRoute();
  const { route } = state;
  const pane = route.mail ? 'mail' : route.addresses ? 'addresses' : 'list';
  if ($('app').dataset.pane !== pane) window.scrollTo(0, 0);
  $('app').dataset.pane = pane;
  if (before.view !== route.view || before.address !== route.address) {
    $('search').value = '';
    pollSoon();
  }
  render();
  if (!route.mail) {
    state.open = null;
    renderMail();
  } else if (state.open?.id !== route.mail || state.open?.addressId !== route.mailAddress) openMail(route.mailAddress, route.mail);
}
addEventListener('hashchange', () => state.loaded && navigate());

$('to-addresses').addEventListener('click', () => (location.hash = '#/addresses'));
$('to-list').addEventListener('click', () => (location.hash = listHash()));

// --- lists ---------------------------------------------------------------

function render() {
  renderAddresses();
  renderCurrent();
  renderMessages();
  const unread = state.messages.filter((m) => !m.read).length;
  document.title = unread ? `(${unread}) TempMail` : 'TempMail';
}

function renderAddresses() {
  const unread = {};
  for (const m of state.messages) if (!m.read) unread[m.addressId] = (unread[m.addressId] ?? 0) + 1;
  const row = (current, hash, name, sub, count, plain) =>
    el('li', {},
      el('button', { 'aria-current': current ? 'true' : null, onclick: () => (location.hash = hash) },
        el('span', { class: `name${plain ? ' plain' : ''}${sub ? '' : ' solo'}` }, name),
        sub && el('span', { class: 'sub' }, sub),
        count > 0 && el('span', { class: 'count', 'aria-label': `${count} unread` }, String(count))));
  const { route } = state;
  $('addresses').replaceChildren(
    ...(state.addresses.length > 1
      ? [row(route.view === 'all', '#/all', 'All mail', null, state.messages.filter((m) => !m.read).length)]
      : []),
    ...state.addresses.map((a) => row(route.address === a.id, `#/a/${a.id}`, a.label || a.address, a.label && a.address, unread[a.id], !a.label)),
  );
}

let currentKey;
function renderCurrent() {
  const address = byId(state.route.address);
  const key = JSON.stringify([state.route.view, address]);
  if (key === currentKey) return;
  currentKey = key;
  if (!address) {
    $('current').replaceChildren(...(state.route.view === 'all' ? [el('h2', { class: 'all-title' }, 'All mail')] : []));
    return;
  }
  $('current').replaceChildren(
    el('div', { class: 'envelope' },
      address.label && el('div', { class: 'label' }, address.label),
      el('div', { class: 'address' }, address.address),
      address.gone && el('p', { class: 'gone' }, "This address doesn't get new mail anymore. Everything it received is still here."),
      el('div', { class: 'actions' },
        el('button', { class: 'copy', onclick: () => copy(address.address, 'Address copied') }, icon('copy'), 'Copy address'),
        el('button', { class: 'icon', 'aria-label': 'Edit label', title: 'Edit label', onclick: () => editLabel(address) }, icon('edit')),
        el('button', { class: 'icon', 'aria-label': 'Delete address', title: 'Delete address', onclick: () => askDeleteAddress(address) }, icon('trash')))));
}

const codeButton = (code) =>
  el('button', { class: 'code', 'aria-label': `Copy code ${code}`, onclick: () => copy(code, 'Code copied') }, el('b', {}, code), el('span', {}, icon('copy'), 'Copy code'));

function renderMessages() {
  const { route } = state;
  const query = $('search').value.trim().toLowerCase();
  const all = state.messages
    .filter((m) => route.view === 'all' || m.addressId === route.address)
    .sort((a, b) => b.date.localeCompare(a.date));
  const shown = query
    ? all.filter((m) => `${m.from?.name} ${m.from?.address} ${m.subject} ${m.preview}`.toLowerCase().includes(query))
    : all;
  $('search').hidden = all.length < 6 && !query;
  $('new-phone').hidden = route.view === 'none';
  $('messages').replaceChildren(
    ...shown.map((m) =>
      el('li', { class: m.read ? null : 'unread' },
        el('button', { class: 'open', 'aria-current': state.route.mail === m.id ? 'true' : null, onclick: () => (location.hash = mailHash(m)) },
          el('span', { class: 'from' }, sender(m.from)),
          el('time', { datetime: m.date }, shortDate(m.date)),
          el('span', { class: 'subject' }, m.subject || 'No subject'),
          m.preview && !m.code && el('span', { class: 'preview' }, m.preview),
          route.view === 'all' && el('span', { class: 'on' }, byId(m.addressId)?.label || byId(m.addressId)?.address || '')),
        m.code && codeButton(m.code))),
  );

  const empty = $('list-empty');
  empty.hidden = shown.length > 0;
  if (shown.length) return;
  if (query) empty.replaceChildren(el('b', {}, 'Nothing found'), 'Try a different word.');
  else if (route.view === 'none') {
    empty.replaceChildren(
      el('b', {}, 'No addresses yet'), 'Make one, paste it on a website, and the mail shows up here.', el('br'),
      el('button', { class: 'primary', onclick: createRandom }, icon('plus'), 'New address'));
  } else if (byId(route.address)?.gone) empty.replaceChildren(el('b', {}, 'No mail'));
  else empty.replaceChildren(el('b', {}, 'No mail yet'), 'New mail shows up here by itself.');
}
$('search').addEventListener('input', renderMessages);

// --- reading a mail --------------------------------------------------------

async function openMail(addressId, id) {
  state.open = { id, addressId, loading: true };
  renderMail();
  try {
    const mail = await api('GET', `messages/${addressId}/${id}`);
    if (state.open?.id !== id) return;
    state.open = { ...mail, id, addressId };
    const entry = state.messages.find((m) => m.id === id && m.addressId === addressId);
    if (entry) entry.read = true;
    render();
  } catch (error) {
    if (state.open?.id !== id) return;
    state.open = { id, addressId, error: error.message };
  }
  renderMail();
}

function renderMail() {
  const mail = state.open;
  $('delete-mail').hidden = !mail || mail.loading || Boolean(mail.error);
  if (!mail) return $('mail').replaceChildren(...(state.messages.length ? [el('div', { class: 'empty' }, 'Pick a mail to read it.')] : []));
  if (mail.loading) return $('mail').replaceChildren(el('div', { class: 'empty' }, 'Opening…'));
  if (mail.error) return $('mail').replaceChildren(el('div', { class: 'empty' }, el('b', {}, "Couldn't open this mail"), mail.error));

  const code = state.messages.find((m) => m.id === mail.id && m.addressId === mail.addressId)?.code;
  const files = mail.attachments
    .map((file, n) => ({ ...file, n }))
    .filter((f) => !f.ref)
    .map((f) =>
      f.saved
        ? el('a', { href: `/api/files/${mail.addressId}/${mail.id}/${f.n}`, download: f.name }, icon('file'), f.name, el('small', {}, size(f.size)))
        : el('span', {}, f.name, el('small', {}, f.unavailable ? "can't be saved" : f.tooBig ? 'too big to save' : 'still saving')));
  const body = el('div');
  $('mail').replaceChildren(
    el('h2', {}, mail.subject || 'No subject'),
    el('div', { class: 'meta' },
      el('b', {}, sender(mail.from)), mail.from?.name ? ` ${mail.from.address}` : '', el('br'),
      `To ${byId(mail.addressId)?.address ?? mail.to.join(', ')}`, el('br'),
      new Date(mail.date).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })),
    code ? codeButton(code) : '',
    files.length ? el('div', { class: 'files' }, ...files) : '',
    body);
  if (mail.html.trim()) showHtml(mail, body, false);
  else body.replaceWith(el('div', { class: 'body-text' }, ...linkify(mail.text.trim() || 'This mail is empty.')));
}

function linkify(text) {
  return text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]])/g).map((part, i) =>
    i % 2 ? el('a', { href: part, target: '_blank', rel: 'noopener noreferrer' }, part) : part);
}

// Mail is shown in a sandbox without scripts. Outside images stay off until asked for,
// because senders use them to see when and where a mail was opened.
async function showHtml(mail, holder, images) {
  const doc = new DOMParser().parseFromString(mail.html, 'text/html');
  doc.querySelectorAll('script, base, meta, link, iframe, object, embed').forEach((n) => n.remove());

  const inline = new Map();
  await Promise.all(
    mail.attachments.map(async (file, n) => {
      if (!file.ref || !file.saved || !file.type.startsWith('image/')) return;
      const res = await fetch(`/api/files/${mail.addressId}/${mail.id}/${n}`).catch(() => null);
      if (res?.ok) inline.set(file.ref, URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: file.type })));
    }),
  );
  if (state.open !== mail) return inline.forEach((url) => URL.revokeObjectURL(url));
  doc.querySelectorAll('img[src^="cid:"], img[src^="attachment:"]').forEach((img) => img.setAttribute('src', inline.get(img.getAttribute('src')) ?? ''));

  const outside = /(src|background|srcset)\s*=\s*["']?\s*(https?:)?\/\/|url\(\s*["']?\s*(https?:)?\/\//i.test(doc.documentElement.outerHTML);
  const policy = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:${images ? ' https:' : ''}`;
  doc.head.insertAdjacentHTML(
    'afterbegin',
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light"><base target="_blank"><style>body{margin:12px;font:16px/1.5 system-ui,sans-serif;color:#1b2333;overflow-wrap:anywhere}img{max-width:100%}</style>`,
  );
  const frame = el('iframe', {
    class: 'body-html',
    title: 'Mail content',
    sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox',
    srcdoc: `<!doctype html>${doc.documentElement.outerHTML}`,
  });
  frame.addEventListener('load', () => fit(frame));
  holder.replaceChildren(
    outside && !images ? el('button', { class: 'quiet images', onclick: () => showHtml(mail, holder, true) }, 'Show images') : '',
    frame,
  );
}

// Wide mails are scaled down to the screen, and the frame grows with its content.
function fit(frame) {
  const page = frame.contentDocument;
  if (!page?.body) return;
  const resize = () => {
    page.documentElement.style.zoom = '';
    const wide = page.documentElement.scrollWidth;
    const zoom = wide > frame.clientWidth + 1 ? frame.clientWidth / wide : 1;
    page.documentElement.style.zoom = zoom === 1 ? '' : String(zoom);
    frame.style.height = '0';
    frame.style.height = `${Math.ceil(page.documentElement.scrollHeight * (zoom === 1 ? 1 : zoom)) + 4}px`;
  };
  resize();
  page.querySelectorAll('img').forEach((img) => img.addEventListener('load', resize));
  let width = frame.clientWidth;
  new ResizeObserver(() => {
    if (frame.clientWidth !== width) {
      width = frame.clientWidth;
      resize();
    }
  }).observe(frame);
}

// --- making, naming and deleting ---------------------------------------------

async function create(options, button) {
  button.disabled = true;
  try {
    const making = api('POST', 'addresses', options);
    // Safari only allows copying right after a tap, so hand it the promise.
    const copied = navigator.clipboard?.write && window.ClipboardItem
      ? navigator.clipboard
          .write([new ClipboardItem({ 'text/plain': making.then((a) => new Blob([a.address], { type: 'text/plain' })) })])
          .then(() => true, () => false)
      : Promise.resolve(false);
    const address = await making;
    state.addresses.unshift(address);
    location.hash = `#/a/${address.id}`;
    navigate();
    toast((await copied) ? 'New address copied' : 'New address ready');
  } finally {
    button.disabled = false;
  }
}

const createRandom = (event) => create({}, event.currentTarget).catch((error) => toast(error.message));
$('new').addEventListener('click', createRandom);
$('new-phone').addEventListener('click', createRandom);

$('new-options').addEventListener('click', async () => {
  $('new-error').textContent = '';
  $('new-hint').hidden = true;
  for (const id of ['new-name', 'new-label']) $(id).value = '';
  $('new-domain').replaceChildren(el('option', { value: '' }, 'Loading…'));
  $('dialog-new').showModal();
  try {
    const domains = await api('GET', 'domains');
    $('new-domain').replaceChildren(...domains.map((d) => el('option', { value: d.domain, 'data-open': d.open }, d.domain)));
    showOpenHint();
  } catch (error) {
    $('new-domain').replaceChildren(el('option', { value: '' }, 'Automatic'));
    $('new-error').textContent = error.message;
  }
});

// Some domains have no password behind them, so a guessable name means a readable inbox.
function showOpenHint() {
  const open = $('new-domain').selectedOptions[0]?.hasAttribute('data-open');
  $('new-hint').hidden = !open || !$('new-name').value.trim();
}
$('new-domain').addEventListener('change', showOpenHint);
$('new-name').addEventListener('input', showOpenHint);

$('dialog-new').querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('new-error').textContent = '';
  try {
    await create({ name: $('new-name').value, domain: $('new-domain').value, label: $('new-label').value }, event.submitter ?? $('new'));
    $('dialog-new').close();
  } catch (error) {
    $('new-error').textContent = error.message;
  }
});

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

let onLabel;
function editLabel(address) {
  $('label-text').value = address.label;
  onLabel = async () => {
    const label = $('label-text').value.trim();
    await api('PATCH', `addresses/${address.id}`, { label });
    const current = byId(address.id);
    if (current) current.label = label;
    render();
  };
  $('dialog-label').showModal();
}
$('dialog-label').querySelector('form').addEventListener('submit', () => onLabel().catch((error) => toast(error.message)));

let onDelete;
function askDelete(title, text, button, action) {
  $('delete-title').textContent = title;
  $('delete-text').textContent = text;
  $('delete-confirm').textContent = button;
  onDelete = action;
  $('dialog-delete').showModal();
}
$('dialog-delete').querySelector('form').addEventListener('submit', () => onDelete().catch((error) => toast(error.message)));

function askDeleteAddress(address) {
  const count = state.messages.filter((m) => m.addressId === address.id).length;
  askDelete(
    'Delete this address?',
    `${address.address} stops working${count ? ` and its ${count === 1 ? 'mail is' : `${count} mails are`} deleted` : ''}. You can't undo this.`,
    'Delete address',
    async () => {
      await api('DELETE', `addresses/${address.id}`);
      state.addresses = state.addresses.filter((a) => a.id !== address.id);
      state.messages = state.messages.filter((m) => m.addressId !== address.id);
      location.hash = '#/addresses';
      navigate();
      toast('Address deleted');
    },
  );
}

$('delete-mail').addEventListener('click', () => {
  const { id, addressId } = state.open;
  askDelete('Delete this mail?', "You can't undo this.", 'Delete mail', async () => {
    await api('DELETE', `messages/${addressId}/${id}`);
    state.messages = state.messages.filter((m) => m.id !== id || m.addressId !== addressId);
    location.hash = listHash();
    toast('Mail deleted');
  });
});

// --- checking for new mail -----------------------------------------------------

let timer;
let busy = false;
let lastTouch = Date.now();
for (const name of ['pointerdown', 'keydown', 'focus']) {
  addEventListener(name, () => {
    const wasIdle = Date.now() - lastTouch > 3 * 60_000;
    lastTouch = Date.now();
    if (wasIdle) pollSoon();
  });
}

// Fast while you're waiting for a mail, slower when the page is left open. Nothing at all in the background.
function pause() {
  const idle = Date.now() - lastTouch;
  if (idle > 30 * 60_000) return 5 * 60_000;
  if (idle > 3 * 60_000) return 30_000;
  return state.route.view === 'all' ? 15_000 : 5000;
}

function pollSoon(delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(poll, delay);
}

function setStatus(text, bad = false) {
  if ($('status').textContent !== text) $('status').textContent = text;
  $('status').classList.toggle('bad', bad);
}

async function poll() {
  if (busy || document.hidden || !state.loaded || $('app').hidden) return;
  const { view, address } = state.route;
  if (view === 'none') return setStatus('');
  busy = true;
  try {
    if (view === 'all') {
      apply(await api('POST', 'check-all', {}));
      setStatus('Checking for mail');
    } else {
      const result = await api('POST', 'check', { address, etag: state.etags[address] });
      state.etags[address] = result.etag;
      const known = byId(address);
      const changed = known && known.gone !== result.gone;
      if (known) known.gone = result.gone;
      if (result.messages) {
        const arrived = result.messages.some((m) => !state.messages.some((o) => o.id === m.id));
        state.messages = [...state.messages.filter((m) => m.addressId !== address), ...result.messages];
        if (arrived && state.route.mail) toast('New mail');
      }
      if (result.messages || changed) render();
      if (result.gone) setStatus('');
      else if (result.reachable) setStatus('Checking for mail');
      else setStatus("Mail service doesn't answer", true);
    }
  } catch (error) {
    if (error.status === 404) await refresh().catch(() => {});
    setStatus(error.offline ? 'No internet' : 'Trying again soon', true);
  } finally {
    busy = false;
    const moved = view !== state.route.view || address !== state.route.address;
    pollSoon(moved ? 0 : pause());
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  lastTouch = Date.now();
  pollSoon();
});

function apply({ addresses, messages }) {
  state.addresses = addresses;
  state.messages = messages;
  render();
}

async function refresh() {
  apply(await api('GET', 'state'));
  navigate();
}

async function start() {
  const data = await api('GET', 'state');
  state.loaded = true;
  state.etags = {};
  state.route = {};
  $('gate').hidden = true;
  $('app').hidden = false;
  Object.assign(state, data);
  navigate();
}

start().catch((error) => {
  if (!$('gate').hidden) return;
  showGate();
  $('login-error').textContent = error.message;
});
