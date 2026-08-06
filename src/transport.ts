import { request as impersRequest } from "impers";

export const UA =
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36";

export interface HttpResult {
	status: number;
	/** Header names normalized to lowercase. */
	headers: Record<string, string>;
	body: Buffer;
}

export interface HttpOptions {
	headers?: Record<string, string>;
	/** Query params appended to the URL. */
	params?: Record<string, string>;
	/** Raw request body bytes. */
	body?: Buffer | string;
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
				allowRedirects: opts.redirects ?? true,
				httpVersion: opts.httpVersion,
				timeout: opts.timeoutSec ?? 300,
				impersonate: "chrome",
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
		[Symbol.iterator](): IterableIterator<[string, string]>;
	},
	body: Buffer,
): HttpResult {
	const out: Record<string, string> = {};
	for (const [name, value] of headers) out[name.toLowerCase()] = value;
	return { status, headers: out, body };
}

export const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded;charset=UTF-8";
