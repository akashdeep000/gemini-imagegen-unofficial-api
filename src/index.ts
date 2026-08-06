export { GeminiImageClient } from "./client.js";
export type { GenerateOptions, GenerateResult, GeneratedImage } from "./client.js";
export { CookieAuthProvider } from "./auth/provider.js";
export type { AuthConfig, AuthState } from "./auth/provider.js";
export type { BrowserSourceConfig, BrowserKind } from "./auth/browserSource.js";
export { syncCookiesFromBrowser } from "./auth/browserSource.js";
export { DEFAULT_COOKIES_FILE, saveCookieFile, loadCookieFile } from "./auth/cookieFile.js";
export { sniffImage } from "./image.js";
export {
	GeminiError,
	SessionExpiredError,
	GenerationFailedError,
	ImageUnavailableError,
	UsageError,
} from "./errors.js";
