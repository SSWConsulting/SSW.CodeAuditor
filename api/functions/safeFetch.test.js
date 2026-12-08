/* eslint-env jest */
jest.mock('node-fetch');
const fetch = require('node-fetch');
const { safeFetch, assertPublicUrl, isBlockedAddress } = require('./safeFetch');

describe('isBlockedAddress', () => {
	test.each([
		'127.0.0.1',
		'10.1.2.3',
		'172.16.0.1',
		'192.168.1.1',
		'169.254.169.254',
		'100.100.100.200',
		'0.0.0.0',
		'::1',
		'::',
		'fd00::1',
		'fe80::1',
		'::ffff:127.0.0.1',
		'::ffff:10.0.0.1',
		'not-an-ip',
	])('blocks %s', (address) => {
		expect(isBlockedAddress(address)).toBe(true);
	});

	test.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('allows %s', (address) => {
		expect(isBlockedAddress(address)).toBe(false);
	});
});

describe('assertPublicUrl', () => {
	test.each([
		'http://localhost/',
		'http://foo.localhost:8080/',
		'http://127.0.0.1/',
		'http://2130706433/',
		'http://0x7f.1/',
		'http://[::1]/',
		'http://[::ffff:127.0.0.1]/',
		'http://169.254.169.254/latest/meta-data',
		'http://metadata.google.internal/computeMetadata/v1/',
		'https://us-central1-sswlinkauditor-c1131.cloudfunctions.net/api/allscans',
		'https://user:pass@example.com/',
		'file:///etc/passwd',
		'ftp://example.com/',
	])('rejects %s', (url) => {
		expect(() => assertPublicUrl(new URL(url))).toThrow();
	});

	test.each([
		'https://example.com/',
		'http://www.ssw.com.au/rules',
		'https://8.8.8.8/',
		// must not be caught by a substring match on the function host
		'https://sswlinkauditor-c1131.cloudfunctions.net.example.com/',
		'https://us-central1-otherproject.cloudfunctions.net/',
	])('accepts %s', (url) => {
		expect(() => assertPublicUrl(new URL(url))).not.toThrow();
	});
});

describe('safeFetch', () => {
	const redirectTo = (location) => ({ status: 302, headers: { get: () => location } });
	const ok = { status: 200, headers: { get: () => null } };

	beforeEach(() => fetch.mockReset());

	test('rejects internal targets without making a request', async () => {
		await expect(safeFetch('http://127.0.0.1:1/')).rejects.toThrow('Cannot fetch from internal host');
		expect(fetch).not.toHaveBeenCalled();
	});

	test.each(['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data', '//localhost/admin', 'file:///etc/passwd'])(
		'does not follow a redirect to %s',
		async (location) => {
			fetch.mockResolvedValueOnce(redirectTo(location));
			await expect(safeFetch('https://example.com/')).rejects.toThrow();
			expect(fetch).toHaveBeenCalledTimes(1);
		}
	);

	test('follows a redirect to a public host without letting fetch auto-redirect', async () => {
		fetch.mockResolvedValueOnce(redirectTo('/next')).mockResolvedValueOnce(ok);
		await expect(safeFetch('https://example.com/')).resolves.toBe(ok);
		expect(fetch.mock.calls.map(([url, options]) => [url, options.redirect])).toEqual([
			['https://example.com/', 'manual'],
			['https://example.com/next', 'manual'],
		]);
	});

	test('gives up after too many redirects', async () => {
		fetch.mockResolvedValue(redirectTo('https://example.com/loop'));
		await expect(safeFetch('https://example.com/')).rejects.toThrow('Too many redirects');
		expect(fetch).toHaveBeenCalledTimes(6);
	});

	test('rejects invalid URLs', async () => {
		await expect(safeFetch('not a url')).rejects.toThrow();
	});
});
