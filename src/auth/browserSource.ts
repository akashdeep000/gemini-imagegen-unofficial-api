import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getCookies, type BrowserName } from "@steipete/sweet-cookie";
import { SessionExpiredError } from "../errors.js";
import { pickAuthPair } from "./cookieFile.js";

/**
 * Browser cookie sync — reads the browser's cookie DB directly from disk via
 * `@steipete/sweet-cookie` (read-only copy of the DB, zero side effects; the
 * browser can stay open). Returns the google.com __Secure-{3,1}PSID[TS]
 * cookies.
 *
 * Browsers are selected by name and handed to sweet-cookie's own backends
 * (auto profile discovery), with one addition: `helium`, a Chromium fork that
 * sweet-cookie cannot discover on its own — it reads through the chrome
 * backend at the Helium profile dir. Any other profile can be given
 * explicitly via `profileDir`.
 *
 * When no browser is given explicitly (no channel/profile), the known browsers
 * are tried in order (chrome -> helium -> edge -> firefox -> safari) and the
 * first one with a complete auth pair wins; missing databases are skipped.
 * Explicit choices never fall back.
 *
 * Keyring: as a generic fallback the v11 key is read once from the Secret
 * Service entry "Chromium Safe Storage" (the label Chromium forks use) and
 * passed via sweet-cookie's env override — inert when no such entry exists.
 *
 * Env overrides:
 *   GEMINI_BROWSER   browser name (chrome|edge|firefox|safari|helium)
 *   GEMINI_PROFILE   explicit profile dir
 */

export type BrowserKind = BrowserName | "helium";

export interface BrowserSourceConfig {
	/** Browser name for explicit single-source mode; auto-detect (chrome then helium) when unset. */
	channel?: BrowserKind;
	/** Chrome-profile dir with Default/Cookies (overrides channel). */
	profileDir?: string;
	/** Log resolution steps to stdout. */
	verbose?: boolean;
}

const AUTH_NAMES = ["__Secure-3PSID", "__Secure-3PSIDTS", "__Secure-1PSID", "__Secure-1PSIDTS"];

const HELIUM_DIR = join(homedir(), ".config", "net.imput.helium");
const HELIUM_DB = join(HELIUM_DIR, "Default", "Cookies");

interface Candidate {
	name: string;
	browser: BrowserName;
	dbPath?: string;
}

/** Auto-detect order: first browser with a complete auth pair wins. */
function autoCandidates(): Candidate[] {
	return [
		{ name: "chrome", browser: "chrome" },
		// helium: Chromium fork, read through the chrome backend
		{ name: "helium", browser: "chrome", dbPath: HELIUM_DB },
		{ name: "edge", browser: "edge" },
		{ name: "firefox", browser: "firefox" },
		{ name: "safari", browser: "safari" },
	];
}

export async function syncCookiesFromBrowser(
	cfg: BrowserSourceConfig,
): Promise<Record<string, string>> {
	const verbose = cfg.verbose ?? process.env.GEMINI_VERBOSE === "1";
	const kind = (cfg.channel ?? process.env.GEMINI_BROWSER) as BrowserKind | undefined;
	const profile = cfg.profileDir ?? process.env.GEMINI_PROFILE;

	let candidates: Candidate[];
	if (profile) {
		const dbPath = join(profile, "Default", "Cookies");
		if (!existsSync(dbPath)) throw new SessionExpiredError(`No cookie database at ${dbPath}.`);
		candidates = [{ name: "profile", browser: "chrome", dbPath }];
	} else if (kind === "helium") {
		if (!existsSync(HELIUM_DB)) {
			throw new SessionExpiredError(`No Helium cookie database at ${HELIUM_DB}.`);
		}
		candidates = [{ name: "helium", browser: "chrome", dbPath: HELIUM_DB }];
	} else if (kind) {
		// explicit browser: single source, no fallback
		candidates = [{ name: kind, browser: kind }];
	} else {
		// no explicit browser: try defaults in order until a complete auth pair
		candidates = autoCandidates();
	}
	if (verbose) {
		const parts = candidates.map((c) => c.name);
		const db = candidates[0]?.dbPath;
		if (db) parts.push(db);
		if (!profile && !kind) parts.push("(auto-detect)");
		console.log(`   [browser] ${parts.join(", ")}`);
	}

	setKeyringPassword();
	let cookies: Record<string, string> = {};
	let warnings: string[] = [];
	for (const c of candidates) {
		if (c.dbPath && !existsSync(c.dbPath)) {
			warnings.push(`${c.name}: cookie database not found`);
			if (verbose) console.warn(`   [browser] ${c.name}: cookie database not found`);
			continue;
		}
		const res = await queryBrowser(c.browser, c.dbPath);
		cookies = {};
		for (const item of res.cookies) if (item.value) cookies[item.name] = item.value;
		warnings = res.warnings;
		if (verbose && warnings.length) for (const w of warnings) console.warn(`   [browser] ${w}`);
		if (Object.keys(pickAuthPair(cookies)).length > 0) {
			if (verbose && c.name !== candidates[0]!.name) {
				console.log(`   [browser] ${c.name} has the auth pair (fallback)`);
			}
			return cookies;
		}
	}
	const why = warnings[0] ? ` (${warnings[0]})` : "";
	throw new SessionExpiredError(
		`No Gemini auth cookies on gemini.google.com${why}. Tried: ${candidates.map((c) => c.name).join(", ")}. ` +
			"Sign in to Gemini in your browser, or pass --browser <name|profile-dir>, then retry.",
	);
}

async function queryBrowser(
	browser: BrowserName,
	dbPath?: string,
): Promise<{ cookies: Awaited<ReturnType<typeof getCookies>>["cookies"]; warnings: string[] }> {
	return getCookies({
		url: "https://gemini.google.com/",
		names: AUTH_NAMES,
		browsers: [browser],
		chromeProfile: dbPath,
		timeoutMs: 15_000,
	});
}

/* ------------------------------- keyring (v11) ------------------------------ */

const CHROMIUM_KEYRING_LABEL = "Chromium Safe Storage";
let keyringLoaded = false;

function setKeyringPassword() {
	if (keyringLoaded) return;
	keyringLoaded = true;
	const r = spawnSync(
		"secret-tool",
		["search", "--all", "xdg:schema", "chrome_libsecret_os_crypt_password_v2"],
		{ encoding: "utf8", timeout: 15_000 },
	);
	if (r.status !== 0 || !r.stdout) return;
	const block = r.stdout.split(/\[\/\d+\]/).find((b) => b.includes(CHROMIUM_KEYRING_LABEL));
	const secret = block?.match(/secret = (.+)/)?.[1];
	if (secret) process.env.SWEET_COOKIE_CHROME_SAFE_STORAGE_PASSWORD = secret.trim();
}
