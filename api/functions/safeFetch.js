const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const fetch = require('node-fetch');

const MAX_REDIRECTS = 5;
const FUNCTION_PROJECT = 'sswlinkauditor-c1131';

// Addresses that must never be reachable through a user supplied URL
// (loopback, private, link-local incl. cloud metadata, CGNAT, multicast, reserved)
const blockedAddresses = new net.BlockList();
[
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
].forEach(([address, prefix]) => blockedAddresses.addSubnet(address, prefix, 'ipv4'));
[
	['::', 127], // unspecified (::) and loopback (::1)
	['64:ff9b::', 96], // NAT64
	['fc00::', 7], // unique local
	['fe80::', 10], // link-local
	['ff00::', 8], // multicast
].forEach(([address, prefix]) => blockedAddresses.addSubnet(address, prefix, 'ipv6'));

// This API's own Cloud Functions host: <region>-<project>.cloudfunctions.net
const isFunctionHost = (hostname) => {
	const [subdomain, ...domain] = hostname.split('.');
	return (
		domain.join('.') === 'cloudfunctions.net' &&
		(subdomain === FUNCTION_PROJECT || subdomain.endsWith(`-${FUNCTION_PROJECT}`))
	);
};

const IPV4_MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

const isBlockedAddress = (address) => {
	const family = net.isIP(address);
	if (family === 4) {
		return blockedAddresses.check(address, 'ipv4');
	}
	if (family === 6) {
		const mapped = IPV4_MAPPED.exec(address);
		if (mapped) {
			return blockedAddresses.check(mapped[1], 'ipv4');
		}
		return blockedAddresses.check(address, 'ipv6');
	}
	// not an IP address at all
	return true;
};

// DNS lookup that refuses to resolve to a blocked address. Used at connection
// time so the address that was validated is the address that gets connected to
// (prevents DNS rebinding).
const safeLookup = (hostname, options, callback) => {
	if (typeof options === 'function') {
		callback = options;
		options = {};
	}
	dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
		if (err) {
			return callback(err);
		}
		if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address))) {
			return callback(new Error('Cannot fetch from internal host'));
		}
		if (options.all) {
			return callback(null, addresses);
		}
		return callback(null, addresses[0].address, addresses[0].family);
	});
};

const httpAgent = new http.Agent({ lookup: safeLookup });
const httpsAgent = new https.Agent({ lookup: safeLookup });

const assertPublicUrl = (target) => {
	if (target.protocol !== 'http:' && target.protocol !== 'https:') {
		throw new Error('Only http and https URLs are supported');
	}
	if (target.username || target.password) {
		throw new Error('URLs with credentials are not supported');
	}

	// WHATWG URL normalises decimal/hex/octal IPv4 forms and wraps IPv6 in []
	const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
	if (
		!hostname ||
		hostname === 'localhost' ||
		hostname.endsWith('.localhost') ||
		hostname.endsWith('.internal') ||
		isFunctionHost(hostname)
	) {
		throw new Error('Cannot fetch from internal host');
	}
	// IP literals never go through the DNS lookup, so check them here
	if (net.isIP(hostname) && isBlockedAddress(hostname)) {
		throw new Error('Cannot fetch from internal host');
	}
};

const fetchHop = async (target, redirectsLeft) => {
	assertPublicUrl(target);

	const resp = await fetch(target.href, {
		redirect: 'manual',
		agent: (parsedUrl) => (parsedUrl.protocol === 'http:' ? httpAgent : httpsAgent),
	});

	const location = resp.headers.get('location');
	if (resp.status < 300 || resp.status >= 400 || !location) {
		return resp;
	}
	if (redirectsLeft <= 0) {
		throw new Error('Too many redirects');
	}
	return fetchHop(new URL(location, target), redirectsLeft - 1);
};

/**
 * Fetch a user supplied URL while preventing server-side request forgery.
 * Only public http(s) hosts are allowed, and every redirect hop is re-validated.
 */
const safeFetch = async (url) => fetchHop(new URL(url), MAX_REDIRECTS);

module.exports = { safeFetch, assertPublicUrl, isBlockedAddress };
