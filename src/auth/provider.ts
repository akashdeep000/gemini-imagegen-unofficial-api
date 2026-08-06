import {
	DEFAULT_COOKIES_FILE,
	loadCookieFile,
	pickAuthPair,
	toCookieHeader,
} from "./cookieFile.js";
import { syncCookiesFromBrowser, type BrowserSourceConfig } from "./browserSource.js";
import { TokenManager, type Tokens } from "./tokens.js";
import { makeHttpClient, type HttpClient } from "../transport.js";
import { SessionExpiredError } from "../errors.js";

export type AuthState = "refreshed" | "expired";

export interface AuthConfig {
	/** "browser": live-sync from a browser (default), "file": static cookies.json. */
	type: "browser" | "file";
	/** cookies.json path for type=file (default ~/.config/gemini-imagegen/cookies.json). */
	cookiesFile?: string;
	/** Browser source config for type=browser. */
	browser?: BrowserSourceConfig;
	/** Language for the page token scrape. */
	lang?: string;
	/** Called on auth state changes. */
	onStateChange?: (state: AuthState, detail?: string) => void;
}

/**
 * Owns the full auth state:
 *  - cookie storage (simple JSON file, the only persisted thing)
 *  - in-memory SNlM0e/FdrFJe/cfb2h tokens
 *  - re-sync + re-scrape on session death
 */
export class CookieAuthProvider {
	readonly lang: string;
	private cookies: Record<string, string> = {};
	private tokens: TokenManager;
	private http: HttpClient;
	private lastSync = 0;

	constructor(
		private cfg: AuthConfig,
		http?: HttpClient,
	) {
		this.lang = cfg.lang ?? "en-GB";
		this.http = http ?? makeHttpClient();
		this.tokens = new TokenManager(this.http, () => this.cookieHeader, this.lang);
	}

	/** Cookie header for RPC calls (always a valid auth pair or empty). */
	get cookieHeader(): string {
		return toCookieHeader(pickAuthPair(this.cookies));
	}

	/** Full cookie map (for hop requests that send the account cookies). */
	get allCookies(): Record<string, string> {
		return { ...this.cookies };
	}

	get tokensCache(): Tokens | null {
		return this.tokens.peek();
	}

	/** Load or sync cookies + scrape tokens. Call once before generating. */
	async init(): Promise<void> {
		await this.refreshCookies(false);
		await this.tokens.ensure();
	}

	/**
	 * Get (or refresh) cookies from the configured source. With type=file the
	 * file is simply re-read; with type=browser the live session is pulled and
	 * written back to cookies.json (cache).
	 */
	async refreshCookies(force = true): Promise<void> {
		const now = Date.now();
		if (!force && now - this.lastSync < 5000) return;
		this.lastSync = now;

		if (this.cfg.type === "file") {
			const path = this.cfg.cookiesFile ?? DEFAULT_COOKIES_FILE;
			this.cookies = loadCookieFile(path);
			if (Object.keys(pickAuthPair(this.cookies)).length === 0) {
				throw new SessionExpiredError(
					`No auth cookies in ${path}. Sign in to Gemini and export the cookie pair ` +
						"(__Secure-3PSID + __Secure-3PSIDTS) into that file, or use auth: { type: 'browser' }.",
				);
			}
			return;
		}

		const fresh = await syncCookiesFromBrowser(this.cfg.browser ?? {});
		this.cookies = fresh;
	}

	/** True when the in-memory tokens are valid. */
	hasValidSession(): boolean {
		return !!this.tokensCache;
	}

	/** Full recover-and-retry path for HTTP 400 / dead session. */
	async recover(): Promise<Tokens> {
		try {
			// 1) tokens rotate per page load: just re-scrape first (cheapest)
			this.tokens.invalidate();
			const tok = await this.tokens.scrape();
			this.cfg.onStateChange?.("refreshed", "tokens");
			return tok;
		} catch {
			// 2) token scrape failed -> the cookies themselves are dead: re-sync
			try {
				await this.refreshCookies(true);
				this.tokens.invalidate();
				const tok = await this.tokens.scrape();
				this.cfg.onStateChange?.("refreshed", "cookies");
				return tok;
			} catch (err2: unknown) {
				this.cfg.onStateChange?.("expired");
				if (err2 instanceof SessionExpiredError) throw err2;
				throw new SessionExpiredError(
					"Session expired and could not be refreshed: " + (err2 as Error).message,
					{ cause: err2 },
				);
			}
		}
	}

	get httpClient(): HttpClient {
		return this.http;
	}
}
