import { randomBytes, randomInt, randomUUID } from "node:crypto";
import template from "./freq_template.json" with { type: "json" };

/**
 * Payload builders: byte-parity ports of scripts/gemini_gen.py. All random
 * fields (nonce, uuid) are injectable for deterministic tests.
 */

const NONCE_SUFFIX = "NAAYSetiCMnpC";

/** Random per-request "!xxxxxxxNAAYSetiCMnpC<base64url(1800B)>" token. */
export function randomNonce(): string {
	return makeNonce(randomBytes);
}

/** Build the StreamGenerate f.req inner payload (97-field template). */
export function streamGenerateFreq(opts: {
	prompt: string;
	lang: string;
	convo?: { cid: string; rid: string; rcId: string; clientToken?: string } | null;
	attachments?: Array<{ storage: string; fname: string; mime: string }>;
	nonce?: string;
	uuid?: string;
}): string {
	const inner: unknown[] = JSON.parse(JSON.stringify(template));
	const nonce = opts.nonce ?? randomNonce();
	const uuid = opts.uuid ?? randomUUID().toUpperCase();
	const set0 = (i: number, v: unknown) => {
		inner[i] = v;
	};
	if (opts.attachments?.length) {
		set0(0, [
			opts.prompt,
			0,
			null,
			opts.attachments.map((a) => [
				[a.storage, 1, null, a.mime],
				a.fname,
				null,
				null,
				null,
				null,
				null,
				null,
				[0],
			]),
			null,
			null,
			0,
		]);
	} else {
		set0(0, [opts.prompt, 0, null, null, null, null, 0]);
	}
	set0(1, [opts.lang]);
	if (opts.convo) {
		set0(2, [
			"c_" + opts.convo.cid,
			"r_" + opts.convo.rid,
			"rc_" + opts.convo.rcId,
			null,
			null,
			null,
			null,
			null,
			null,
			opts.convo.clientToken ?? "",
		]);
	} else {
		set0(2, Array(10).fill(null));
	}
	set0(3, nonce);
	set0(59, uuid);
	return JSON.stringify([null, JSON.stringify(inner)]);
}

/**
 * c8o8Fe batchexecute inner payload: resolves the full-res URL for a
 * generated image from the StreamGenerate signature + content key.
 */
export function c8o8FePayload(opts: {
	signature: string;
	contentKey: string;
	cid: string;
	rid: string;
	rcId: string;
	nonce?: string;
}): string {
	const nonce3 = opts.nonce ?? randomAlnum(6).repeat(3);
	return JSON.stringify([
		[
			[null, null, null, [null, null, null, null, null, opts.signature]],
			[opts.contentKey, 0],
			null,
			[
				20,
				"",
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				0,
				null,
				"imagen_default.complaintflow",
			],
			null,
			null,
			null,
			null,
			null,
			nonce3,
		],
		["r_" + opts.rid, "rc_" + opts.rcId, "c_" + opts.cid, null, nonce3],
		1,
		0,
		1,
	]);
}

/** Delete-chat RPC payloads (GzXR5e then qWymEb). */
export function deleteGzXR5ePayload(cid: string): string {
	return JSON.stringify(["c_" + cid]);
}

export function deleteQWymEbPayload(cid: string): string {
	return JSON.stringify(["c_" + cid, [1, null, 0, 1]]);
}

/** batchexecute f.req wrapper: [[[rpcid, payloadJson, null, "generic"]]]. */
export function batchFreq(rpcid: string, payloadJson: string): string {
	return JSON.stringify([[[rpcid, payloadJson, null, "generic"]]]);
}

export function randomReqid(): number {
	return randomInt(1, 999999);
}

export function randomAlnum(n: number): string {
	const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
	let out = "";
	for (let i = 0; i < n; i++) out += chars[randomInt(chars.length)];
	return out;
}

export function makeNonce(rng: (n: number) => Uint8Array): string {
	return "!" + randomAlnum(7) + NONCE_SUFFIX + Buffer.from(rng(1800)).toString("base64url");
}

export function makeNonce3(rng: (n: number) => Uint8Array): string {
	return Buffer.from(rng(6)).toString("base64url").slice(0, 6).repeat(3);
}
