import { request as impersRequest } from "impers";
import type { MultipartField } from "impers";

/**
 * Chrome 145 fingerprint. Gemini's Device Bound Session Credentials reject the
 * older default fingerprint: the page still yields tokens, but every RPC then
 * answers HTTP 400. Keep the UA and the impersonation target in sync.
 */
export const IMPERSONATE = "chrome145";
export const UA =
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

export interface HttpResult {
	status: number;
	/** Header names normalized to lowercase. */
	headers: Record<string, string>;
	/** Every Set-Cookie header value (multi-value headers are preserved). */
	setCookies: string[];
	body: Buffer;
}

export interface HttpOptions {
	headers?: Record<string, string>;
	/** Query params appended to the URL. */
	params?: Record<string, string>;
	/** Raw request body bytes. */
	body?: Buffer | string;
	/** Multipart form fields (content-push uploads). */
	multipart?: MultipartField[];
	/** Follow 3xx redirects (default true). */
	redirects?: boolean;
	/** Force HTTP version ("1.1" | "3"); undefined = curl-impersonate default. */
	httpVersion?: "1.1" | "3";
	timeoutSec?: number;
}

/**
 * HTTP layer over `impers` (curl-impersonate binding). Inject a fake one in
 * tests. All callers go through this so the transport can be swapped without
 * touching the rest of the code.
 */
export interface HttpClient {
	request(method: "GET" | "POST", url: string, opts?: HttpOptions): Promise<HttpResult>;
	get(url: string, opts?: HttpOptions): Promise<HttpResult>;
	post(url: string, opts?: HttpOptions): Promise<HttpResult>;
}

export function makeHttpClient(): HttpClient {
	return {
		async request(method, url, opts = {}) {
			const res = await impersRequest(method, url, {
				headers: opts.headers,
				params: opts.params,
				content: typeof opts.body === "string" ? Buffer.from(opts.body) : opts.body,
				multipart: opts.multipart,
				allowRedirects: opts.redirects ?? true,
				httpVersion: opts.httpVersion,
				timeout: opts.timeoutSec ?? 300,
				impersonate: IMPERSONATE,
			});
			return normalize(res.status, res.headers, res.content);
		},
		get(url, opts = {}) {
			return this.request("GET", url, opts);
		},
		post(url, opts = {}) {
			return this.request("POST", url, opts);
		},
	};
}

export function normalize(
	status: number,
	headers: {
		get(name: string): string | null;
		getAll?(name: string): string[];
		[Symbol.iterator](): IterableIterator<[string, string]>;
	},
	body: Buffer,
): HttpResult {
	const out: Record<string, string> = {};
	for (const [name, value] of headers) out[name.toLowerCase()] = value;
	const setCookies = headers.getAll ? headers.getAll("set-cookie") : [];
	return { status, headers: out, setCookies, body };
}

export const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded;charset=UTF-8";
