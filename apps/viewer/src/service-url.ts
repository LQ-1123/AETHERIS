const VIEWER_DEV_PORTS = new Set(['4173', '5173']);

/**
 * Validate an operator-provided PACS Service endpoint before attempting
 * authentication.  The Viewer and Service are separate products, so common
 * Vite/preview ports are rejected with a targeted explanation.
 */
export function validateServiceUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('PACS Service 地址格式无效。');
  }
  if (VIEWER_DEV_PORTS.has(url.port)) {
    throw new Error('该地址是 Viewer 页面，不是 PACS Service。请填写 Service 的 HTTPS 地址，例如 https://pacs.example.com:8443。');
  }
  if (url.protocol !== 'https:') throw new Error('PACS Service 必须使用 HTTPS 地址。');
  if (!url.hostname || url.username || url.password) {
    throw new Error('PACS Service 地址必须包含主机，且不能包含用户名或密码。');
  }
  return url;
}

export function serviceLoginError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/\b404\b|not found/i.test(message)) {
    return '该地址未发现 PACS 登录接口。请确认填写的是 AETHERIS Service HTTPS 地址，而不是 Viewer 页面或其他 Web 服务。';
  }
  if (/failed to fetch|networkerror|connection refused|error sending request/i.test(message)) {
    return '无法连接 PACS Service。请检查服务器地址、网络、防火墙和 TLS 证书。';
  }
  return message;
}
