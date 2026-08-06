/** Typed errors thrown by the library. */

export class GeminiError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "GeminiError";
	}
}

/** Session is dead: cookies stale/rotated and could not be refreshed. */
export class SessionExpiredError extends GeminiError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "SessionExpiredError";
	}
}

/** StreamGenerate produced no image signature / content key (rate limit, block). */
export class GenerationFailedError extends GeminiError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "GenerationFailedError";
	}
}

/** Image URL resolution or hop/download chain failed. */
export class ImageUnavailableError extends GeminiError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "ImageUnavailableError";
	}
}

/** No image output configured / reference image missing etc. */
export class UsageError extends GeminiError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "UsageError";
	}
}
