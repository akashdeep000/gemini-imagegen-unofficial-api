import {
	DEFAULT_COOKIES_FILE,
	loadCookieFile,
	pickAuthPair,
	toCookieHeader,
} from "./cookieFile.js";
import { syncCookiesFromBrowser, type BrowserSourceConfig } from "./browserSource.js";
import { TokenManager, type Tokens } from "./tokens.js";
import { makeHttpClient, UA, type HttpClient } from "../transport.js";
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

const ROTATE_URL = "https://accounts.google.com/RotateCookies";
const DEFAULT_PUSH_ID = "feeds/mcudyrk2a4khkz";

/**
 * Cookies the image CDN accepts. Sending the full browser jar (accounts-host
 * cookies, `__Host-GAPS`, `_ga*`, COMPASS, …) makes the download host answer
 * 403 even though the same request with this subset returns the image.
 */
const DOWNLOAD_COOKIE_NAMES = new Set([
	"HSID",
	"SSID",
	"APISID",
	"SAPISID",
	"__Secure-1PAPISID",
	"__Secure-3PAPISID",
	"SID",
	"__Secure-1PSID",
	"__Secure-3PSID",
	"GOOGLE_ABUSE_EXEMPTION",
	"NID",
	"__Secure-1PSIDTS",
	"__Secure-1PSIDRTS",
	"__Secure-3PSIDTS",
	"__Secure-3PSIDRTS",
	"SIDCC",
	"__Secure-1PSIDCC",
	"__Secure-3PSIDCC",
]);

/**
 * Owns the full auth state:
 *  - cookie storage (browser DB or a JSON file)
 *  - in-memory SNlM0e/FdrFJe/cfb2h tokens
 *  - cookie rotation, re-sync and re-scrape on session death
 */
export class CookieAuthProvider {
	private currentLang: string;
	private cookies: Record<string, string> = {};
	private tokens: TokenManager;
	private http: HttpClient;
	private lastSync = 0;

	constructor(
		private cfg: AuthConfig,
		http?: HttpClient,
	) {
		this.currentLang = cfg.lang ?? "en-GB";
		this.http = http ?? makeHttpClient();
		this.tokens = new TokenManager(this.http, () => this.cookieHeader, this.currentLang);
	}

	get lang(): string {
		return this.currentLang;
	}

	/** Upload push id scraped from the page, with the web app's default. */
	get pushId(): string {
		return this.tokensCache?.pushId ?? DEFAULT_PUSH_ID;
	}

	/**
	 * Cookie header for RPC calls: every synced Google cookie, not just the
	 * preferred pair. Sending one pair alone makes Gemini treat the request as
	 * signed out and answer HTTP 400.
	 */
	get cookieHeader(): string {
		return toCookieHeader(this.cookies);
	}

	/**
	 * Cookie subset for `lh3.googleusercontent.com` / media downloads. Keep it
	 * separate from `cookieHeader`: the CDN 403s when the full jar is sent.
	 */
	get downloadCookieHeader(): string {
		return Object.entries(this.cookies)
			.filter(([name]) => DOWNLOAD_COOKIE_NAMES.has(name))
			.map(([name, value]) => `${name}=${value}`)
			.join("; ");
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
		this.adoptPageLanguage();
	}

	/**
	 * Get (or refresh) cookies from the configured source. With type=file the
	 * file is simply re-read; with type=browser the live session is pulled.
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
					`No auth cookies in ${path}. Sign in to Gemini and export the cookies ` +
						"(__Secure-1PSID + __Secure-1PSIDTS) into that file, or use auth: { type: 'browser' }.",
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
			// 1) tokens rotate per page load: re-scrape first (cheapest)
			this.tokens.invalidate();
			await this.rotateCookies().catch(() => {});
			const tok = await this.tokens.scrape();
			this.adoptPageLanguage();
			this.cfg.onStateChange?.("refreshed", "tokens");
			return tok;
		} catch {
			// 2) token scrape failed -> the cookies themselves are dead: re-sync
			try {
				await this.refreshCookies(true);
				this.tokens.invalidate();
				await this.rotateCookies().catch(() => {});
				const tok = await this.tokens.scrape();
				this.adoptPageLanguage();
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

	/**
	 * Rotate `__Secure-1PSIDTS` via Google's RotateCookies endpoint. Best-effort:
	 * browsers refresh it themselves, and a failure here is not fatal.
	 */
	async rotateCookies(): Promise<void> {
		if (!this.cookies["__Secure-1PSID"]) return;
		const res = await this.http.post(ROTATE_URL, {
			headers: {
				"User-Agent": UA,
				"Content-Type": "application/json",
				Origin: "https://accounts.google.com",
				...(this.cookieHeader ? { Cookie: this.cookieHeader } : {}),
			},
			body: '[000,"-0000000000000000000"]',
			timeoutSec: 60,
		});
		const rotated = res.setCookies.flatMap(parseSetCookie);
		for (const [name, value] of rotated) {
			if (name.startsWith("__Secure-") || name === "SIDCC") this.cookies[name] = value;
		}
	}

	get httpClient(): HttpClient {
		return this.http;
	}

	private adoptPageLanguage(): void {
		const language = this.tokensCache?.language;
		if (language) {
			this.currentLang = language;
			this.tokens.setLanguage(language);
		}
	}
}

/** Parse every `name=value` pair from a Set-Cookie header. */
function parseSetCookie(header: string): Array<[string, string]> {
	const first = header.split(";")[0] ?? "";
	const index = first.indexOf("=");
	if (index <= 0) return [];
	return [[first.slice(0, index).trim(), first.slice(index + 1).trim()]];
}
