import { isIPv4, isIPv6 } from "node:net";
import { LiveError } from "./errors";

function publicV4(b: number[]): boolean {
	const [a, c, d] = [b[0] as number, b[1] as number, b[2] as number];
	const private_ = a === 10 || (a === 172 && c >= 16 && c <= 31) || (a === 192 && c === 168);
	const loopback = a === 127;
	const linkLocal = a === 169 && c === 254;
	const unspecified = b.every((x) => x === 0);
	const multicast = a >= 224 && a <= 239;
	const broadcast = b.every((x) => x === 255);
	const documentation =
		(a === 192 && c === 0 && d === 2) || (a === 198 && c === 51 && d === 100) || (a === 203 && c === 0 && d === 113);
	return (
		!private_ &&
		!loopback &&
		!linkLocal &&
		!unspecified &&
		!multicast &&
		!broadcast &&
		!documentation &&
		a !== 0 &&
		a < 224 &&
		!(a === 100 && c >= 64 && c <= 127) &&
		!(a === 198 && (c === 18 || c === 19)) &&
		!(a === 192 && c === 0 && d === 0)
	);
}

/** The eight 16-bit groups of an IPv6 text address (zone already removed). */
function segments(address: string): number[] {
	let text = address;
	const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (tail) {
		const o = [tail[1], tail[2], tail[3], tail[4]].map(Number) as [number, number, number, number];
		text = `${text.slice(0, text.length - tail[0].length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
	}
	const groups = (s: string) => (s === "" ? [] : s.split(":").map((g) => Number.parseInt(g, 16)));
	const at = text.indexOf("::");
	if (at < 0) return groups(text);
	const left = groups(text.slice(0, at));
	const right = groups(text.slice(at + 2));
	return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/** Port of `public_ip`: false for anything that is not a globally routable unicast address. */
export function publicIp(ip: string): boolean {
	const zone = ip.indexOf("%");
	const address = zone >= 0 ? ip.slice(0, zone) : ip;
	if (isIPv4(address)) return publicV4(address.split(".").map(Number));
	if (!isIPv6(address)) return false;
	const s = segments(address);
	// Ipv6Addr::to_ipv4: mapped (::ffff:a.b.c.d) and compatible (::a.b.c.d) forms.
	if (s.slice(0, 5).every((x) => x === 0) && (s[5] === 0 || s[5] === 0xffff)) {
		const hi = s[6] as number;
		const lo = s[7] as number;
		return publicV4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
	}
	const first = s[0] as number;
	const second = s[1] as number;
	// Stricter than Rust: NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address that must itself be public.
	if (first === 0x64 && second === 0xff9b && s.slice(2, 6).every((x) => x === 0)) {
		const hi = s[6] as number;
		const lo = s[7] as number;
		return publicV4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
	}
	if (first === 0x2002) return publicV4([second >> 8, second & 0xff, (s[2] as number) >> 8, (s[2] as number) & 0xff]);
	return !(
		(first & 0xff00) === 0xff00 ||
		(first & 0xfe00) === 0xfc00 ||
		(first & 0xffc0) === 0xfe80 ||
		// Stricter than Rust: deprecated site-local fec0::/10 and the discard-only prefix 100::/64.
		(first & 0xffc0) === 0xfec0 ||
		(first === 0x100 && s.slice(1, 4).every((x) => x === 0)) ||
		(first === 0x2001 && second === 0xdb8)
	);
}

/** Port of `validate_public_addresses`: empty or any non-public address is refused. */
export function validatePublicAddresses(addresses: readonly string[]): void {
	if (addresses.length === 0 || addresses.some((a) => !publicIp(a))) {
		throw new LiveError("http", "non-public-address");
	}
}
