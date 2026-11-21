import { randomBytes, randomInt, randomUUID } from "node:crypto";

/**
 * Request payload builders, ported from the web app's JSPB arrays.
 *
 * The old implementation replayed a captured 97-field template; Google has
 * since moved several flags and the captured template now produces stale
 * requests. The builders below construct the current 81-field StreamGenerate
 * array from scratch, mirroring the web app field by field.
 */

/** Streaming flag: 1 = stream the response. */
const STREAMING_FLAG_INDEX = 7;
/** Extended thinking: 2 = thinking, 1 = standard. */
const THINKING_FLAG_INDEX = 80;
/** Internal model number, mirrored from the model header. */
const MODEL_NUMBER_INDEX = 79;
/** Per-request UUID. */
const UUID_INDEX = 59;

export interface ConvoRef {
	/** `c_...` chat id */
	cid: string;
	/** `r_...` reply id */
	rid: string;
	/** `rc_...` reply candidate id */
	rcid: string;
	/** Context token from the previous turn, when the response carried one. */
	clientToken?: string;
}

export interface AttachmentRef {
	/** `/contrib_service/...` storage path returned by the upload. */
	storage: string;
	filename: string;
}

export interface StreamGenerateOptions {
	prompt: string;
	lang: string;
	convo?: ConvoRef | null;
	attachments?: AttachmentRef[];
	/** Internal model number from the discovered model list. */
	modelNumber?: number;
	/** 2 for extended thinking, 1 otherwise. */
	thinking?: number;
	/** Injectable for deterministic tests. */
	uuid?: string;
}

const DEFAULT_METADATA: unknown[] = ["", "", "", null, null, null, null, null, null, ""];

/** Build the StreamGenerate f.req payload. */
export function streamGenerateFreq(opts: StreamGenerateOptions): string {
	const inner: unknown[] = Array.from({ length: 81 }, () => null);
	inner[0] = [
		opts.prompt,
		0,
		null,
		opts.attachments?.length ? opts.attachments.map((a) => [[a.storage], a.filename]) : null,
		null,
		null,
		0,
	];
	inner[1] = [opts.lang];
	inner[2] = opts.convo ? metadataFor(opts.convo) : DEFAULT_METADATA;
	inner[6] = [1];
	inner[STREAMING_FLAG_INDEX] = 1;
	inner[10] = 1;
	inner[11] = 0;
	inner[17] = [[0]];
	inner[18] = 0;
	inner[27] = 1;
	inner[30] = [4];
	inner[41] = [1];
	inner[53] = 0;
	inner[UUID_INDEX] = opts.uuid ?? randomUUID().toUpperCase();
	inner[61] = [];
	inner[68] = 1;
	inner[MODEL_NUMBER_INDEX] = opts.modelNumber ?? 1;
	inner[THINKING_FLAG_INDEX] = opts.thinking ?? 1;
	return JSON.stringify([null, JSON.stringify(inner)]);
}

function metadataFor(convo: ConvoRef): unknown[] {
	const metadata = [...DEFAULT_METADATA];
	metadata[0] = convo.cid;
	metadata[1] = convo.rid;
	metadata[2] = convo.rcid;
	metadata[9] = convo.clientToken ?? "";
	return metadata;
}

/**
 * Current c8o8Fe payload: resolve the full-size URL for a generated image from
 * its `image_generation_content` id plus the chat/reply ids.
 */
export function c8o8FePayload(opts: {
	imageId: string;
	cid: string;
	rid: string;
	rcid: string;
}): string {
	return JSON.stringify([
		[
			[null, null, null, [null, null, null, null, null, ""]],
			[opts.imageId, 0],
			null,
			[19, ""],
			null,
			null,
			null,
			null,
			null,
			"",
		],
		[opts.rid, opts.rcid, opts.cid, null, ""],
		1,
		0,
		1,
	]);
}

/**
 * Legacy c8o8Fe payload for the older signature + content-key response shape.
 * Kept as a fallback for accounts still served that format.
 */
export function legacyC8o8FePayload(opts: {
	signature: string;
	contentKey: string;
	cid: string;
	rid: string;
	rcid: string;
}): string {
	const nonce = randomAlnum(6).repeat(3);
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
			nonce,
		],
		[opts.rid, opts.rcid, opts.cid, null, nonce],
		1,
		0,
		1,
	]);
}

/** Delete-chat RPC payloads (GzXR5e then qWymEb), ids already prefixed. */
export function deleteGzXR5ePayload(cid: string): string {
	return JSON.stringify([cid]);
}

export function deleteQWymEbPayload(cid: string): string {
	return JSON.stringify([cid, [1, null, 0, 1]]);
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

export function randomHex(n: number): string {
	return randomBytes(n).toString("hex");
}
