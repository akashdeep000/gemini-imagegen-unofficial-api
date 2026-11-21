import { decodePartBody, parseFrames, rpcPartBodies, tryParse } from "./frames.js";

/**
 * Parsers for StreamGenerate and batchexecute bodies.
 *
 * StreamGenerate frames carry a JSON array whose `[1]` is the chat/reply
 * metadata and whose `[4]` is the candidate list. Generated images live in the
 * candidate's rich content block, field 7. Older responses exposed the same
 * image through a `googleusercontent.com/image_generation_content/<n>` marker
 * plus an `$A...` signature; that shape is still parsed as a fallback.
 */

export interface GeneratedImageRef {
	/** Direct `lh3.googleusercontent.com` URL (watermarked preview). */
	url: string;
	/** `http://googleusercontent.com/image_generation_content/<n>` id. */
	imageId: string;
	mime: string;
	width: number;
	height: number;
	filename: string;
}

export interface LegacyImageRef {
	signature: string;
	contentKey: string;
}

export interface StreamArtifacts {
	chatId: string;
	replyId: string;
	candidateId: string;
	text: string;
	images: GeneratedImageRef[];
	clientToken: string | null;
	errorCode: number | null;
	completed: boolean;
	/** Old response shape: signature + content key instead of rich content. */
	legacy: LegacyImageRef | null;
}

const SIGNATURE_RE = /\$A[A-Za-z0-9_+/=-]+/g;
const CONTENT_KEY_RE = /https?:\/\/googleusercontent\.com\/image_generation_content\/\d+/;
const GENERATED_IMAGE_FIELD = 7;

export function parseStream(raw: string): StreamArtifacts {
	const out: StreamArtifacts = {
		chatId: "",
		replyId: "",
		candidateId: "",
		text: "",
		images: [],
		clientToken: null,
		errorCode: null,
		completed: false,
		legacy: null,
	};

	for (const part of parseFrames(raw)) {
		if (!Array.isArray(part)) continue;
		if (part[0] !== "wrb.fr" && part[1] !== null) continue;

		const errorCode = nestedNumber(part, [5, 2, 0, 1, 0]);
		if (errorCode !== null) out.errorCode = errorCode;

		const body = decodePartBody(part);
		if (body === undefined || body === null) continue;
		const record = Array.isArray(body) ? body : null;
		if (record === null) continue;

		readMetadata(record[1], out);
		readSparseMetadata(record[2], out);

		const candidates = record[4];
		if (!Array.isArray(candidates)) continue;
		for (const candidate of candidates) {
			if (!Array.isArray(candidate)) continue;
			const rcid = candidate[0];
			if (typeof rcid === "string" && rcid !== "") out.candidateId = rcid;

			const text = nestedString(candidate, [1, 0]);
			if (text !== "") out.text = text;

			const completion = nestedNumber(candidate, [8, 0]);
			if (completion === 2) out.completed = true;

			for (const image of parseGeneratedImages(candidate[12])) {
				if (!out.images.some((seen) => seen.imageId === image.imageId && seen.url === image.url)) {
					out.images.push(image);
				}
			}
		}
	}

	if (out.images.length === 0) {
		const contentKey = CONTENT_KEY_RE.exec(raw)?.[0] ?? null;
		const signatures = [...raw.matchAll(SIGNATURE_RE)].map((match) => match[0]);
		const signature = signatures.at(-1) ?? null;
		if (contentKey !== null && signature !== null) out.legacy = { signature, contentKey };
	}

	return out;
}

/** First URL returned by a c8o8Fe batchexecute response. */
export function extractGgUrl(raw: string): string | null {
	const body = rpcPartBodies(raw, "c8o8Fe")[0];
	if (Array.isArray(body)) {
		const first = body[0];
		if (typeof first === "string" && first.startsWith("http")) return first;
	}
	if (typeof body === "string" && body.startsWith("http")) return body;
	const match = /https:\/\/[^\s"\\]+/.exec(raw);
	return match?.[0] ?? null;
}

function parseGeneratedImages(richContent: unknown): GeneratedImageRef[] {
	const field = getField(richContent, GENERATED_IMAGE_FIELD);
	if (!Array.isArray(field)) return [];

	// Current shape: field[0] is the list of generated-image entries.
	const entries = Array.isArray(field[0]) ? field[0] : field;
	const images: GeneratedImageRef[] = [];
	for (const entry of entries) {
		if (!Array.isArray(entry)) continue;
		const meta = Array.isArray(entry[0]) ? entry[0][3] : undefined;
		const url = Array.isArray(meta) ? meta[3] : undefined;
		if (typeof url !== "string" || !url.startsWith("http")) continue;
		const imageId = Array.isArray(entry[1]) ? entry[1][0] : undefined;
		const dimensions = Array.isArray(meta?.[15]) ? (meta[15] as unknown[]) : [];
		images.push({
			url,
			imageId:
				typeof imageId === "string" && imageId !== ""
					? imageId
					: `http://googleusercontent.com/image_generation_content/${images.length}`,
			mime: typeof meta?.[11] === "string" ? meta[11] : "image/png",
			width: typeof dimensions[0] === "number" ? dimensions[0] : 0,
			height: typeof dimensions[1] === "number" ? dimensions[1] : 0,
			filename: typeof meta?.[2] === "string" ? meta[2] : "",
		});
	}
	return images;
}

/**
 * JSPB arrays put sparse high-numbered fields in a dict in their final slot,
 * keyed by field number + 1. Field 7 can therefore be at index 7 or key "8".
 */
function getField(container: unknown, index: number): unknown {
	if (!Array.isArray(container) || container.length === 0) return undefined;
	const value = container[index];
	const last = container.at(-1);
	const hasBundle = typeof last === "object" && last !== null && !Array.isArray(last);
	// A dict in the final slot is the sparse bundle itself, not this field's value.
	if (!isEmptyContainer(value) && !(hasBundle && value === last)) return value;
	if (hasBundle) {
		const sparse = (last as Record<string, unknown>)[String(index + 1)];
		if (!isEmptyContainer(sparse)) return sparse;
	}
	return undefined;
}

function isEmptyContainer(value: unknown): boolean {
	if (value === null || value === undefined) return true;
	if (Array.isArray(value) && value.length === 0) return true;
	return typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

function readMetadata(meta: unknown, out: StreamArtifacts): void {
	if (!Array.isArray(meta)) return;
	if (typeof meta[0] === "string" && meta[0].startsWith("c_")) {
		out.chatId = meta[0];
		if (typeof meta[1] === "string" && meta[1].startsWith("r_")) out.replyId = meta[1];
		return;
	}
	if (Array.isArray(meta[1])) {
		const cid = meta[1][0];
		const rid = meta[1][1];
		if (typeof cid === "string") out.chatId = cid;
		if (typeof rid === "string") out.replyId = rid;
	}
}

function readSparseMetadata(extra: unknown, out: StreamArtifacts): void {
	if (!extra || typeof extra !== "object" || Array.isArray(extra)) return;
	const record = extra as Record<string, unknown>;
	const token = record["21"];
	if (Array.isArray(token) && typeof token[0] === "string") out.clientToken = token[0];
	const rcid = record["18"];
	if (typeof rcid === "string" && rcid.startsWith("rc_")) out.candidateId = rcid;
}

function nestedNumber(value: unknown, path: number[]): number | null {
	const found = nested(value, path);
	return typeof found === "number" && Number.isInteger(found) ? found : null;
}

function nestedString(value: unknown, path: number[]): string {
	const found = nested(value, path);
	return typeof found === "string" ? found : "";
}

function nested(value: unknown, path: number[]): unknown {
	let current = value;
	for (const index of path) {
		if (!Array.isArray(current)) return undefined;
		current = current[index];
	}
	return current;
}

export { tryParse };
