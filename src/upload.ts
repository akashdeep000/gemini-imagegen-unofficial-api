import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { GeminiError } from "./errors.js";
import { UA, type HttpClient } from "./transport.js";

/**
 * Reference-image upload (Bard resumable protocol). Recorded in
 * captures/har/edit_with_ref.har: no cookies required.
 *  - start:  POST push.clients6.google.com/upload/  body "File name: <name>"
 *  - final:  POST the resumable URL with raw bytes, X-Goog-Upload-Command:
 *            "upload, finalize" -> response body is the /contrib_service path.
 */

const UPLOAD_URL = "https://push.clients6.google.com/upload/";
const PUSH_ID = "feeds/mcudyrk2a4khkz";
const CLIENT_PCTX = "CgcSBWjK7pYx";

const BASE_HEADERS = {
	"Push-ID": PUSH_ID,
	"X-Client-Pctx": CLIENT_PCTX,
	"X-Tenant-Id": "bard-storage",
	Referer: "https://gemini.google.com/",
	"User-Agent": UA,
};

export interface UploadedImage {
	/** /contrib_service/ttl_1d/<token> storage path for StreamGenerate. */
	storagePath: string;
	filename: string;
	mime: string;
}

/**
 * A reference image: a local file path, or raw bytes with an optional
 * upload filename (mime is derived from it; both can be overridden).
 */
export type RefImageInput =
	| string
	| {
			data: Buffer;
			name?: string;
			mime?: string;
	  };

export function mimeForFile(name: string): string {
	const lower = name.toLowerCase();
	if (lower.endsWith(".png")) return "image/png";
	if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
	if (lower.endsWith(".webp")) return "image/webp";
	if (lower.endsWith(".gif")) return "image/gif";
	if (lower.endsWith(".bmp")) return "image/bmp";
	return "image/png";
}

export async function uploadImage(http: HttpClient, path: string): Promise<UploadedImage> {
	return uploadImageData(http, readFileSync(path), basename(path));
}

export async function uploadImageData(
	http: HttpClient,
	data: Buffer,
	name: string,
	mime?: string,
): Promise<UploadedImage> {
	const filename = basename(name);
	const resolvedMime = mime ?? mimeForFile(filename);

	// 1) start: negotiate the resumable URL
	const start = await http.post(UPLOAD_URL, {
		body: Buffer.from(`File name: ${filename}`, "utf8"),
		headers: {
			...BASE_HEADERS,
			"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
			"X-Goog-Upload-Command": "start",
			"X-Goog-Upload-Header-Content-Length": String(data.length),
			"X-Goog-Upload-Protocol": "resumable",
		},
		timeoutSec: 60,
	});
	const uploadUrl = start.headers["x-goog-upload-url"];
	if (start.status !== 200 || !uploadUrl) {
		throw new GeminiError(
			`Upload start failed: HTTP ${start.status}, no x-goog-upload-url (${start.body.toString("utf8").slice(0, 200)})`,
		);
	}

	// 2) upload + finalize with the raw bytes
	const final = await http.post(uploadUrl, {
		body: data,
		headers: {
			...BASE_HEADERS,
			"Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
			"X-Goog-Upload-Command": "upload, finalize",
			"X-Goog-Upload-Offset": "0",
		},
		timeoutSec: 120,
	});
	const storagePath = final.body.toString("utf8").trim();
	if (final.status !== 200 || !storagePath.startsWith("/")) {
		throw new GeminiError(
			`Upload finalize failed: HTTP ${final.status} (${storagePath.slice(0, 200)})`,
		);
	}
	return { storagePath, filename, mime: resolvedMime };
}
