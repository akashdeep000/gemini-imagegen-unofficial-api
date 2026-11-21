import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SessionExpiredError } from "../errors.js";

/**
 * Cookie storage: one simple JSON file.
 *
 *   {
 *     "__Secure-3PSID": "...",
 *     "__Secure-3PSIDTS": "...",
 *     "__Secure-1PSID": "...",   // fallback pair, optional
 *     "__Secure-1PSIDTS": "..."
 *   }
 *
 * Values are written by hand or with saveCookieFile(); `--auth-type file`
 * loads them. Browser sessions are never written to disk — they are read
 * live from the browser's cookie DB (see browserSource.ts).
 */

export const DEFAULT_COOKIES_FILE = join(
	process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
	"gemini-imagegen",
	"cookies.json",
);

// Gemini is a first-party Google property: it authenticates on the 1P pair.
// The 3P pair is only a fallback (and is sent alongside, never instead).
const PREFERRED_PAIRS: ReadonlyArray<readonly [string, string]> = [
	["__Secure-1PSID", "__Secure-1PSIDTS"],
	["__Secure-3PSID", "__Secure-3PSIDTS"],
];

/** Load a cookies.json file; returns {} if missing. */
export function loadCookieFile(path: string): Record<string, string> {
	try {
		const raw = JSON.parse(readFileSync(resolve(path), "utf8"));
		if (raw && typeof raw === "object") {
			const out: Record<string, string> = {};
			for (const [k, v] of Object.entries(raw)) {
				if (typeof v === "string" && v.length > 0) out[k] = v;
			}
			return out;
		}
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw err;
	}
	return {};
}

export function saveCookieFile(path: string, cookies: Record<string, string>): void {
	const p = resolve(path);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, JSON.stringify(cookies, null, 2) + "\n");
}

/** Pick the best auth pair present; falls back to the 1P pair. */
export function pickAuthPair(cookies: Record<string, string>): Record<string, string> {
	for (const [main, ts] of PREFERRED_PAIRS) {
		if (cookies[main] && cookies[ts]) return { [main]: cookies[main], [ts]: cookies[ts] };
	}
	return {};
}

/** "name=value; name2=value2" header string (excludes empty values). */
export function toCookieHeader(cookies: Record<string, string>): string {
	return Object.entries(cookies)
		.filter(([, v]) => v.length > 0)
		.map(([k, v]) => `${k}=${v}`)
		.join("; ");
}

export function requireCookies(cookies: Record<string, string>, source: string): void {
	if (Object.keys(pickAuthPair(cookies)).length === 0) {
		throw new SessionExpiredError(
			`No valid Gemini auth cookies found${source ? ` (source: ${source})` : ""}. ` +
				"Sign in to Gemini in the browser and re-sync (or write the cookies.json manually).",
		);
	}
}
