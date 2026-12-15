async function authenticateUser(request, env) {
  if (typeof env.resolveIdentity === 'function') {
    const user = await env.resolveIdentity(request);
    if (!user || typeof user.id !== 'string' || !user.id.trim()) return null;
    return {id:user.id, name:typeof user.name === 'string' && user.name.trim() ? user.name.trim().slice(0,100) : 'Demo account'};
  }

  // Enable only behind the managed Sites gateway that supplies these headers.
  if (env.SKYNET_TRUST_SITES_IDENTITY !== '1') return null;
  const id = request.headers.get('oai-authenticated-user-id');
  if (!id) return null;
  const email = request.headers.get('oai-authenticated-user-email');
  return {id, name:email?.split('@')[0] || 'Demo account'};
}

function authLink(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  try {
    const base = new URL('https://skynet.invalid');
    const resolved = new URL(value, base);
    return resolved.origin === base.origin ? resolved.pathname + resolved.search + resolved.hash : null;
  } catch { return null; }
}

function authLinks(env) {
  const sites = env.SKYNET_TRUST_SITES_IDENTITY === '1';
  return {
    signIn:authLink(env.SKYNET_SIGN_IN_PATH) ?? (sites ? '/signin-with-chatgpt?return_to=%2F' : null),
    signOut:authLink(env.SKYNET_SIGN_OUT_PATH) ?? (sites ? '/signout-with-chatgpt?return_to=%2F' : null),
  };
}
