/**
 * Zero-dep image helpers: size sniffing (IHDR / SOF0 / VP8 / GIF header),
 * aspect-ratio parsing, and PNG metadata stripping.
 */

import { UsageError } from "./errors.js";

export interface ImageMeta {
	width: number;
	height: number;
	mime: string;
}

export interface AspectRatio {
	/** Ratio numerator, e.g. 16 for 16:9. */
	width: number;
	/** Ratio denominator, e.g. 9 for 16:9. */
	height: number;
}

/** Parse `16:9`, `16x9`, or `1920x1080` into a reduced ratio. */
export function parseAspectRatio(input: string): AspectRatio {
	const match = /^\s*(\d+)\s*[:x/]\s*(\d+)\s*$/i.exec(input);
	if (!match) {
		throw new UsageError(`Invalid aspect ratio "${input}" (expected W:H, e.g. 16:9)`);
	}
	const width = Number(match[1]);
	const height = Number(match[2]);
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
		throw new UsageError(`Invalid aspect ratio "${input}" (both sides must be positive)`);
	}
	const divisor = gcd(width, height);
	return { width: width / divisor, height: height / divisor };
}

/**
 * Google's image CDN accepts `=w<width>-h<height>-c` and center-crops to that
 * box. Return the largest box with the requested ratio that fits inside the
 * source image (so the result is never upscaled), or null when the source is
 * already close enough to the requested ratio.
 */
export function aspectCropSuffix(
	sourceWidth: number,
	sourceHeight: number,
	ratio: AspectRatio,
): string | null {
	if (
		!Number.isFinite(sourceWidth) ||
		!Number.isFinite(sourceHeight) ||
		sourceWidth <= 0 ||
		sourceHeight <= 0 ||
		ratio.width <= 0 ||
		ratio.height <= 0
	) {
		return null;
	}

	const target = ratio.width / ratio.height;
	const source = sourceWidth / sourceHeight;
	if (Math.abs(source - target) < 0.0005) return null;

	let width: number;
	let height: number;
	if (source > target) {
		height = Math.floor(sourceHeight);
		width = Math.floor(height * target);
	} else {
		width = Math.floor(sourceWidth);
		height = Math.floor(width / target);
	}
	if (width <= 0 || height <= 0) return null;
	return `=w${width}-h${height}-c`;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_METADATA_CHUNKS = new Set(["caBX", "eXIf", "tEXt", "zTXt", "iTXt"]);

/**
 * Drop C2PA / EXIF / textual chunks from a PNG. This removes the Content
 * Credentials manifest embedded by Google, but not SynthID (which lives in the
 * pixels). Non-PNG data is returned unchanged.
 */
export function stripPngMetadata(data: Buffer): Buffer {
	if (data.length < 8 || !data.subarray(0, 8).equals(PNG_SIGNATURE)) return data;

	const parts: Buffer[] = [PNG_SIGNATURE];
	let offset = 8;
	let changed = false;
	while (offset + 12 <= data.length) {
		const length = data.readUInt32BE(offset);
		const typeStart = offset + 4;
		const type = data.toString("ascii", typeStart, typeStart + 4);
		const chunkEnd = offset + 12 + length;
		if (chunkEnd > data.length) return data; // malformed: keep the original
		if (PNG_METADATA_CHUNKS.has(type)) {
			changed = true;
		} else {
			parts.push(data.subarray(offset, chunkEnd));
		}
		offset = chunkEnd;
		if (type === "IEND") break;
	}
	return changed ? Buffer.concat(parts) : data;
}

function gcd(a: number, b: number): number {
	while (b !== 0) {
		const next = a % b;
		a = b;
		b = next;
	}
	return a;
}

export function sniffImage(data: Buffer): ImageMeta {
	if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
		return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), mime: "image/png" };
	}
	if (data.length > 4 && data.readUInt16BE(0) === 0xffd8) {
		const m = scanJpeg(data);
		if (m) return { ...m, mime: "image/jpeg" };
	}
	if (
		data.length > 30 &&
		data.toString("ascii", 0, 4) === "RIFF" &&
		data.toString("ascii", 8, 12) === "WEBP"
	) {
		return {
			width: data.readUInt16LE(26) & 0x3fff,
			height: data.readUInt16LE(28) & 0x3fff,
			mime: "image/webp",
		};
	}
	if (data.length > 10 && data.toString("ascii", 0, 6) === "GIF89a") {
		return { width: data.readUInt16LE(6), height: data.readUInt16LE(8), mime: "image/gif" };
	}
	return { width: 0, height: 0, mime: "application/octet-stream" };
}

function scanJpeg(data: Buffer): { width: number; height: number } | null {
	let i = 2;
	while (i + 9 < data.length) {
		if (data[i] !== 0xff) {
			i++;
			continue;
		}
		const marker = data[i + 1];
		if (marker === undefined) break;
		if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
			i += 2;
			continue;
		}
		const len = data.readUInt16BE(i + 2);
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return { height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
		}
		i += 2 + len;
	}
	return null;
}
