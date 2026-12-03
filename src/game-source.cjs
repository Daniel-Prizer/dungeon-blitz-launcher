'use strict';

function modernAddress(value) {
  try {
    const source = new URL(value);
    if (
      source.protocol !== 'https:' ||
      source.port ||
      source.username ||
      source.password ||
      !['/', '/web', '/web/'].includes(source.pathname) ||
      !['dungeonblitzr.theminesa.studio', 'dungeonblitz.theminesa.studio'].includes(source.hostname)
    )
      return null;
    const target = new URL('https://dungeonblitz.theminesa.studio/web');
    const language = source.searchParams.get('lang');
    if (language && /^[a-z-]{2,8}$/i.test(language)) target.searchParams.set('lang', language);
    return target.href;
  } catch {
    return null;
  }
}

function originalAddress(value) {
  if (!modernAddress(value)) return null;
  const target = new URL(value);
  target.pathname = '/';
  target.hash = '';
  return target.href;
}

function publicRequest(url, signal, headers) {
  return fetch(url, {
    redirect: 'error',
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
      : AbortSignal.timeout(25000),
    credentials: 'omit',
    headers,
  });
}

async function limitedBody(response, limit) {
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    throw Error('Public game resource unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('Public game resource exceeds limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function publicBytes(url, limit, signal) {
  return limitedBody(await publicRequest(url, signal), limit);
}

// Revalidates a cached copy with the origin's own validators (the origin sends
// no-cache, must-revalidate). Returns { notModified: true } on 304, otherwise the
// current bytes and their validators.
async function revalidatedBytes(url, limit, signal, validators) {
  const headers = {};
  if (validators?.etag) headers['If-None-Match'] = validators.etag;
  if (validators?.lastModified) headers['If-Modified-Since'] = validators.lastModified;
  const response = await publicRequest(url, signal, headers);
  if (response.status === 304 && Object.keys(headers).length) {
    try {
      await response.body?.cancel?.();
    } catch {}
    return { notModified: true };
  }
  const bytes = await limitedBody(response, limit);
  return {
    bytes,
    etag: response.headers.get('etag') || '',
    lastModified: response.headers.get('last-modified') || '',
  };
}

module.exports = { modernAddress, originalAddress, publicBytes, revalidatedBytes };
