async function api(path, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (method === 'POST') {
    init.headers['content-type'] = 'application/json';
    init.headers[REQUEST_HEADER] = '1';
    init.body = JSON.stringify(body || {});
  }
  const res = await fetch(path, init);
  let payload = null;
  try { payload = await res.json(); } catch { payload = null; }
  if (!res.ok || !payload || payload.ok === false) {
    const err = new Error((payload && payload.error) || ('请求失败（HTTP ' + res.status + '）'));
    err.code = payload && payload.code;
    err.status = res.status;
    throw err;
  }
  return payload.data;
}

