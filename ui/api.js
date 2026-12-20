export class RequestError extends Error {
  constructor(message, code, retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export async function request(method, params = {}, epoch = 0) {
  const result = await window.desktop.request(method, params, epoch);
  return unwrap(result);
}

export function unwrap(result) {
  if (result?.ok) return result.data;
  throw new RequestError(result?.error?.message ?? '本地服务没有返回结果。',
    result?.error?.code, result?.error?.retryable);
}

export const effortLabels = {
  none: '关闭', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高',
};

export function shortDate(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value));
}
