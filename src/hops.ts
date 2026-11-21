import { ImageUnavailableError } from "./errors.js";
import { aspectCropSuffix, type AspectRatio } from "./image.js";
import { UA, type HttpClient } from "./transport.js";

/**
 * Image CDN download.
 *
 * The `lh3.googleusercontent.com/gg-dl/...` URL from StreamGenerate is already
 * the real image asset: append `=s0` for full resolution and follow the 302
 * chain. Two details matter and both were 403 sources:
 *
 *  - the CDN only accepts the `.google.com` auth cookie subset, not the full
 *    browser jar (accounts-host cookies, `__Host-GAPS`, `_ga*`, COMPASS, …)
 *  - the chain crosses to `work.fife.usercontent.google.com`, so cookies must
 *    be re-sent on every hop; a normal client drops them on the cross-origin
 *    redirect.
 */

const DOWNLOAD_ACCEPT = "image/avif,image/webp,image/apng,image/*,*/*;q=0.8";

export interface DownloadedImage {
	data: Buffer;
	mime: string;
	finalUrl: string;
}

export interface ResolveImageOptions {
	/** Sent as Referer; the chat URL is preferred when available. */
	referer?: string;
	/** Exact output ratio; the CDN center-crops to it. */
	aspectRatio?: AspectRatio;
	/** Source dimensions from StreamGenerate metadata, used to size the crop. */
	sourceWidth?: number;
	sourceHeight?: number;
	maxHops?: number;
}

/** Follow the CDN chain until image bytes arrive. */
export async function resolveImage(
	http: HttpClient,
	rootUrl: string,
	cookies: string,
	options: ResolveImageOptions = {},
): Promise<DownloadedImage> {
	const {
		referer = "https://gemini.google.com/",
		aspectRatio,
		sourceWidth = 0,
		sourceHeight = 0,
		maxHops = 8,
	} = options;
	const crop =
		aspectRatio && sourceWidth && sourceHeight
			? aspectCropSuffix(sourceWidth, sourceHeight, aspectRatio)
			: null;
	let current = imageFullResUrl(rootUrl, crop ?? "=s0");
	const headers = downloadHeaders(cookies, referer);

	for (let hop = 0; hop < maxHops; hop++) {
		let res;
		try {
			res = await http.get(current, {
				headers,
				redirects: false,
				timeoutSec: 180,
			});
		} catch (err: unknown) {
			throw new ImageUnavailableError(
				`Image download failed at ${current}: ${(err as Error).message}`,
				{ cause: err },
			);
		}

		if (res.status >= 300 && res.status < 400) {
			const location = res.headers["location"];
			if (!location) {
				throw new ImageUnavailableError(
					`Image CDN returned HTTP ${res.status} without a Location at ${current}`,
				);
			}
			current = new URL(location, current).toString();
			continue;
		}

		const contentType = res.headers["content-type"] ?? "";
		if (contentType.startsWith("image/")) {
			return {
				data: res.body,
				mime: contentType.split(";")[0]!.trim(),
				finalUrl: current,
			};
		}

		if (res.status !== 200) {
			throw new ImageUnavailableError(
				`Image CDN returned HTTP ${res.status} at ${current}: ` +
					res.body.toString("utf8").slice(0, 160).replace(/\s+/g, " "),
			);
		}

		// A few responses are a text/plain pointer to the next asset URL.
		const text = res.body.toString("utf8").trim();
		if (text.startsWith("http")) {
			current = text.split("\n")[0]!.trim();
			continue;
		}

		throw new ImageUnavailableError(
			`Image CDN returned [${contentType || "no content-type"}] at ${current}: ` +
				text.slice(0, 160).replace(/\s+/g, " "),
		);
	}

	throw new ImageUnavailableError(`Image download exceeded ${maxHops} redirects`);
}

/**
 * `gg-dl/<token>` may carry an old option suffix (`=s1024-rj`). Drop anything
 * from the first `=` in the last path segment, then append the requested
 * transform. `=s0` keeps the original size/format (PNG); `=w<w>-h<h>-c`
 * center-crops to an exact aspect ratio.
 */
export function imageFullResUrl(url: string, suffix = "=s0"): string {
	if (url.includes("contribution.usercontent.google.com")) return url;
	const slash = url.lastIndexOf("/");
	if (slash < 0) return `${url}${suffix}`;
	const segment = url.slice(slash + 1);
	const eq = segment.indexOf("=");
	const base = eq >= 0 ? url.slice(0, slash + 1) + segment.slice(0, eq) : url;
	return `${base}${suffix}`;
}

function downloadHeaders(cookies: string, referer: string): Record<string, string> {
	return {
		...(cookies ? { Cookie: cookies } : {}),
		Origin: "https://gemini.google.com",
		Referer: referer,
		Accept: DOWNLOAD_ACCEPT,
		"User-Agent": UA,
	};
}
