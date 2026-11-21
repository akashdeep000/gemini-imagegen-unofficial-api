export { GeminiImageClient } from "./client.js";
export type { GenerateOptions, GenerateResult, GeneratedImage } from "./client.js";
export { CookieAuthProvider } from "./auth/provider.js";
export {
	batchModelHeader,
	computeCapacity,
	modelHeader,
	parseUserStatus,
	resolveModel,
} from "./models.js";
export type { GeminiModel, UserStatus } from "./models.js";
export type { AuthConfig, AuthState } from "./auth/provider.js";
export type { BrowserSourceConfig, BrowserKind } from "./auth/browserSource.js";
export { syncCookiesFromBrowser } from "./auth/browserSource.js";
export { DEFAULT_COOKIES_FILE, saveCookieFile, loadCookieFile } from "./auth/cookieFile.js";
export { parseFrames, rpcPartBodies } from "./frames.js";
export { imageFullResUrl } from "./hops.js";
export { parseStream, extractGgUrl } from "./artifacts.js";
export type { GeneratedImageRef, LegacyImageRef, StreamArtifacts } from "./artifacts.js";
export { sniffImage, parseAspectRatio, aspectCropSuffix, stripPngMetadata } from "./image.js";
export type { AspectRatio, ImageMeta } from "./image.js";
export { removeVisibleWatermark } from "./watermark.js";
export type { WatermarkRemoval } from "./watermark.js";
export {
	GeminiError,
	SessionExpiredError,
	GenerationFailedError,
	ImageUnavailableError,
	UsageError,
} from "./errors.js";
