import { isIP } from 'node:net'

const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
]

/**
 * Reject destination URLs that point back into our own network. This checks the
 * hostname as written; it does not resolve DNS, so it is a guard against mistakes and
 * casual abuse, not a full SSRF defence. Run workers with egress rules for that.
 */
export function destinationUrlProblem(raw: string, allowHttp: boolean): string | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'must be an absolute URL'
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    return allowHttp ? 'must use http or https' : 'must use https'
  }
  if (url.username || url.password) return 'must not contain credentials'

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    return 'must not point to a local host'
  }
  const ipVersion = isIP(host)
  if (ipVersion === 4 && PRIVATE_V4.some((re) => re.test(host)))
    return 'must not point to a private address'
  if (
    ipVersion === 6 &&
    (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe80/.test(host))
  ) {
    return 'must not point to a private address'
  }
  return undefined
}
