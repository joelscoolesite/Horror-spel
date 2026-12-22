import * as auth from '../../lib/auth.mjs';
import * as mail from '../../lib/mail.mjs';
import * as store from '../../lib/store.mjs';

export const config = { path: '/api/*' };

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });

const isId = (id) => /^[A-Za-z0-9_-]{1,80}$/.test(id);

export default async function handler(req, context) {
  const parts = new URL(req.url).pathname.split('/').filter(Boolean).slice(1);
  try {
    return await route(req, context, `${req.method} ${parts[0] ?? ''}`, parts.slice(1));
  } catch (error) {
    if (error instanceof mail.UserError) return json({ error: error.message }, error.status);
    console.error(error);
    return json({ error: 'Something went wrong on the server. Try again.' }, 500);
  }
}

async function route(req, context, action, args) {
  const body = req.method === 'POST' || req.method === 'PATCH' ? await req.json().catch(() => ({})) : {};

  if (action === 'POST login') {
    const problem = auth.passwordProblem();
    if (problem) return json({ error: 'setup', problem }, 503);
    const result = await auth.login(body.password, context?.ip);
    return result.cookie
      ? json({ ok: true }, 200, { 'set-cookie': result.cookie })
      : json({ error: result.error }, result.status);
  }
  if (action === 'POST logout') return json({ ok: true }, 200, { 'set-cookie': auth.logoutCookie() });

  if (!auth.isLoggedIn(req)) {
    const problem = auth.passwordProblem();
    return problem ? json({ error: 'setup', problem }, 503) : json({ error: 'login' }, 401);
  }
  if (!args.every(isId)) return json({ error: 'Not found' }, 404);
  const [address, message, file] = args;

  switch (action) {
    case 'GET state':
      return json(await mail.fullState());
    case 'POST check':
      return json(await mail.check(String(body.address), body.etag));
    case 'POST check-all':
      await mail.syncAll(8000);
      return json(await mail.fullState());
    case 'GET domains':
      return json(await mail.domainChoices());
    case 'POST addresses':
      return json(await mail.createAddress(body), 201);
    case 'PATCH addresses':
      await store.changeAddress(address, { label: mail.cleanLabel(body.label) });
      return json({ ok: true });
    case 'DELETE addresses':
      if (!address) break;
      await mail.deleteAddress(address);
      return json({ ok: true });
    case 'GET messages':
      if (!message) break;
      return json(await mail.openMessage(address, message));
    case 'DELETE messages':
      if (!message) break;
      await store.removeMessage(address, message);
      return json({ ok: true });
    case 'GET files': {
      const data = file && (await store.getFile(address, message, file));
      if (!data) break;
      // Never let a browser open an attachment as a page on this site.
      return new Response(data, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment',
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, max-age=86400',
        },
      });
    }
  }
  return json({ error: 'Not found' }, 404);
}
