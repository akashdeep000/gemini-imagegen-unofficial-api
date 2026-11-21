/**
 * Google's batchexecute / StreamGenerate responses are a sequence of
 * length-prefixed JSON frames:
 *
 *   )]}'
 *   177
 *   [["wrb.fr",null,"[...]"]]
 *   25
 *   [["e",4,null,null,140]]
 *
 * The number counts UTF-16 code units and includes the newline that follows
 * it. Frames are parsed here once, so every caller works with real JSON
 * instead of regexes over the raw body.
 */

const XSSI_PREFIX = ")]}'";

/** Parse every complete frame in a response body. */
export function parseFrames(raw: string): unknown[] {
	let content = raw;
	if (content.startsWith(XSSI_PREFIX)) content = content.slice(XSSI_PREFIX.length);
	content = content.replace(/^\s+/, "");

	const out: unknown[] = [];
	while (content.length > 0) {
		const marker = /^(\d+)\n/.exec(content);
		if (!marker) break;
		const units = Number(marker[1]);
		content = content.slice(marker[0].length);

		// The marker counts the newline it already consumed, so the payload is
		// units - 1 characters. JS string length is already in UTF-16 units.
		const payload = content.slice(0, Math.max(0, units - 1));
		content = content.slice(Math.max(0, units - 1));
		if (payload.trim() === "") continue;

		const parsed = tryParse(payload);
		if (parsed === undefined) continue;
		if (Array.isArray(parsed)) out.push(...parsed);
		else out.push(parsed);
	}
	return out;
}

/** All part bodies in a batchexecute response for one rpcid. */
export function rpcPartBodies(raw: string, rpcid: string): unknown[] {
	const bodies: unknown[] = [];
	for (const part of parseFrames(raw)) {
		if (!Array.isArray(part)) continue;
		if (part[1] !== rpcid) continue;
		const body = decodePartBody(part);
		if (body !== undefined) bodies.push(body);
	}
	return bodies;
}

/** Decode `part[2]`, which is a JSON string in every batchexecute response. */
export function decodePartBody(part: unknown): unknown {
	if (!Array.isArray(part)) return undefined;
	const body = part[2];
	if (typeof body !== "string") return body ?? undefined;
	return tryParse(body);
}

/** JSON.parse that returns undefined instead of throwing. */
export function tryParse(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}
