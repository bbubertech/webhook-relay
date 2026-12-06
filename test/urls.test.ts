import { describe, expect, it } from 'vitest'
import { destinationUrlProblem } from '../src/admin/urls.js'

describe('destinationUrlProblem', () => {
  it.each(['https://hooks.example.com/in', 'https://93.184.216.34/x', 'https://[2606:4700::1]/'])(
    'accepts %s',
    (url) => expect(destinationUrlProblem(url, false)).toBeUndefined(),
  )

  it.each([
    ['ftp://example.com', 'must use https'],
    ['http://example.com', 'must use https'],
    ['https://user:pw@example.com', 'must not contain credentials'],
    ['https://localhost:8080', 'must not point to a local host'],
    ['https://db.internal/', 'must not point to a local host'],
    ['https://127.0.0.1/', 'must not point to a private address'],
    ['https://10.1.2.3/', 'must not point to a private address'],
    ['https://172.20.0.5/', 'must not point to a private address'],
    ['https://169.254.169.254/latest/meta-data', 'must not point to a private address'],
    ['https://[::1]/', 'must not point to a private address'],
    ['https://[fd00::1]/', 'must not point to a private address'],
    ['not a url', 'must be an absolute URL'],
  ])('rejects %s', (url, problem) => expect(destinationUrlProblem(url, false)).toBe(problem))

  it('allows plain http only when configured', () => {
    expect(destinationUrlProblem('http://example.com', true)).toBeUndefined()
  })
})
