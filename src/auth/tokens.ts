import { SessionExpiredError } from "../errors.js";
import { makeHttpClient, type HttpClient, UA } from "../transport.js";

/**
 * SNlM0e / FdrFJe / cfb2h token lifecycle.
 *
 * These rotate per page load and are scraped from the /app HTML each
 * session. They are page-bound CSRF/session tokens, never persisted.
 */

export interface Tokens {
	snlm0e: string;
	fdrfje: string;
	cfb2h: string;
}

const APP_URL = "https://gemini.google.com/app";
const KEYS: ReadonlyArray<readonly [string, keyof Tokens]> = [
	["SNlM0e", "snlm0e"],
	["FdrFJe", "fdrfje"],
	["cfb2h", "cfb2h"],
];

/** Extract `"KEY":"value"` pairs (as embedded by the app page). */
export function scrapeTokens(html: string): Partial<Tokens> {
	const out: Partial<Tokens> = {};
	for (const [key, attr] of KEYS) {
		const m = html.match(new RegExp(`${key}"\\s*:\\s*"([^"]+)"`));
		if (m?.[1]) out[attr] = m[1];
	}
	return out;
}

export function isSignedInPage(html: string): boolean {
	// Logged-out pages don't embed SNlM0e; when signed in it is always present.
	return /"SNlM0e"\s*:\s*"/.test(html);
}

export class TokenManager {
	private tokens: Tokens | null = null;
	private lastAttempt = 0;

	constructor(
		private http: HttpClient = makeHttpClient(),
		private cookieHeader: () => string,
		private lang = "en-GB",
	) {}

	/** Current tokens, scraping the page if needed. */
	async ensure(): Promise<Tokens> {
		if (this.tokens) return this.tokens;
		return this.scrape();
	}

	/** Force a fresh scrape (after a 400 / session refresh). */
	async scrape(): Promise<Tokens> {
		const now = Date.now();
		if (now - this.lastAttempt < 1500) {
			// avoid hammering the page when several paths call recover() at once
			await new Promise((r) => setTimeout(r, now - this.lastAttempt));
		}
		for (let attempt = 0; attempt < 4; attempt++) {
			const html = await this.fetchPage();
			const out = scrapeTokens(html);
			if (out.snlm0e && out.fdrfje && out.cfb2h) {
				this.tokens = { snlm0e: out.snlm0e, fdrfje: out.fdrfje, cfb2h: out.cfb2h };
				this.lastAttempt = Date.now();
				return this.tokens;
			}
			if (attempt < 3) await sleep(2000);
		}
		this.lastAttempt = Date.now();
		throw new SessionExpiredError(
			"Could not read SNlM0e/FdrFJe/cfb2h from the Gemini page. The session is stale " +
				"or the account was signed out — refresh the cookies and retry.",
		);
	}

	/** Current tokens without scraping (null until first ensure/scrape). */
	peek(): Tokens | null {
		return this.tokens;
	}

	invalidate(): void {
		this.tokens = null;
	}

	private async fetchPage(): Promise<string> {
		try {
			const res = await this.http.get(APP_URL, {
				headers: {
					"User-Agent": UA,
					"Accept-Language": this.lang,
					...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}),
				},
				timeoutSec: 60,
			});
			return res.body.toString("utf8");
		} catch {
			return "";
		}
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}
