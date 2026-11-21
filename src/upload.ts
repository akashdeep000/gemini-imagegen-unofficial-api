import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { GeminiError } from "./errors.js";
import { UA, type HttpClient } from "./transport.js";

/**
 * Reference-image upload.
 *
 * Current web app: multipart POST to content-push.googleapis.com/upload with
 * the account's Push-ID; the response body is the `/contrib_service/...`
 * storage path used by StreamGenerate.
 *
 * The older resumable protocol (push.clients6.google.com) is kept as a
 * fallback for accounts/rollouts still served that endpoint.
 */

const UPLOAD_URL = "https://content-push.googleapis.com/upload";
const LEGACY_UPLOAD_URL = "https://push.clients6.google.com/upload/";
const LEGACY_PUSH_ID = "feeds/mcudyrk2a4khkz";
const CLIENT_PCTX = "CgcSBWjK7pYx";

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

export async function uploadImage(
	http: HttpClient,
	path: string,
	pushId: string,
): Promise<UploadedImage> {
	return uploadImageData(http, readFileSync(path), basename(path), pushId);
}

export async function uploadImageData(
	http: HttpClient,
	data: Buffer,
	name: string,
	pushId: string,
	mime?: string,
): Promise<UploadedImage> {
	const filename = basename(name);
	const resolvedMime = mime ?? mimeForFile(filename);

	try {
		const res = await http.post(UPLOAD_URL, {
			multipart: [{ name: "file", value: data, filename, contentType: resolvedMime }],
			headers: {
				Origin: "https://gemini.google.com",
				Referer: "https://gemini.google.com/",
				"X-Tenant-Id": "bard-storage",
				"Push-ID": pushId,
				"User-Agent": UA,
			},
			timeoutSec: 120,
		});
		const storagePath = res.body.toString("utf8").trim();
		if (res.status === 200 && storagePath.startsWith("/")) {
			return { storagePath, filename, mime: resolvedMime };
		}
	} catch {
		// fall through to the legacy resumable upload
	}

	return uploadLegacy(http, data, filename, resolvedMime);
}

async function uploadLegacy(
	http: HttpClient,
	data: Buffer,
	filename: string,
	mime: string,
): Promise<UploadedImage> {
	const baseHeaders = {
		"Push-ID": LEGACY_PUSH_ID,
		"X-Client-Pctx": CLIENT_PCTX,
		"X-Tenant-Id": "bard-storage",
		Referer: "https://gemini.google.com/",
		"User-Agent": UA,
	};

	const start = await http.post(LEGACY_UPLOAD_URL, {
		body: Buffer.from(`File name: ${filename}`, "utf8"),
		headers: {
			...baseHeaders,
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

	const final = await http.post(uploadUrl, {
		body: data,
		headers: {
			...baseHeaders,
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
	return { storagePath, filename, mime };
}
