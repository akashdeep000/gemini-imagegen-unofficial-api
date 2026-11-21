import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
	extractGgUrl,
	parseStream,
	type GeneratedImageRef,
	type LegacyImageRef,
} from "./artifacts.js";
import { CookieAuthProvider, type AuthConfig } from "./auth/provider.js";
import { GeminiError, GenerationFailedError, ImageUnavailableError, UsageError } from "./errors.js";
import { resolveImage } from "./hops.js";
import type { GeminiModel } from "./models.js";
import {
	parseAspectRatio,
	sniffImage,
	stripPngMetadata,
	type AspectRatio,
	type ImageMeta,
} from "./image.js";
import { RpcClient, type Convo } from "./rpc.js";
import { clearState, loadState, saveState } from "./state.js";
import { makeHttpClient, type HttpClient } from "./transport.js";
import { uploadImage, uploadImageData, type RefImageInput, type UploadedImage } from "./upload.js";
import { removeVisibleWatermark } from "./watermark.js";

export interface GeneratedImage extends ImageMeta {
	/** Full image bytes — feed directly to ffmpeg / S3 / etc. */
	data: Buffer;
	size: number;
	/** Prompt index in the batch. */
	turn: number;
	/** Image index within a turn (0 when the turn produced one image). */
	index: number;
	chatId: string;
	/** File written only when a save `path` was configured, else null. */
	path: string | null;
	/** Whether the visible Gemini sparkle was removed (undefined when disabled). */
	watermarkRemoved?: boolean;
}

export interface GenerateOptions {
	/** One prompt, or several: consecutive turns in the same chat. */
	turns: string | string[];
	/**
	 * Reference images attached to the first turn (repeatable): a local file
	 * path, or raw bytes via `{ data, name?, mime? }`.
	 */
	refImages?: RefImageInput[];
	/**
	 * Optional save location (mirrors the CLI `--output` flag).
	 * - a directory (existing, or trailing `/`): writes `img_<turn>.<ext>`
	 * - a file path: may contain `%d` for the turn index (required for multi-turn)
	 * - omitted: images stay in memory (`path: null`)
	 */
	output?: string;
	/** Delete the chat from the UI after the full batch succeeds (default true). */
	deleteChat?: boolean;
	/** Model name, display name or hex id; omitted = the account default. */
	model?: string;
	/** Extended thinking, when the selected model supports it. */
	thinking?: boolean;
	/**
	 * Exact output aspect ratio (e.g. `"16:9"`, `"1:1"`). Google's image CDN
	 * center-crops the generated image to this ratio; it is not an RPC field.
	 */
	aspectRatio?: string;
	/**
	 * Remove PNG C2PA/EXIF/text chunks. This strips the embedded Content
	 * Credentials manifest, not Google's invisible SynthID watermark.
	 * Default: true.
	 */
	stripMetadata?: boolean;
	/**
	 * Remove Gemini's visible bottom-right sparkle with reverse alpha blending.
	 * Default: true. This removes the visible overlay only; SynthID remains.
	 */
	removeWatermark?: boolean;
	/** Resume a chat from a state file written by a previous run. */
	resumeStateFile?: string;
	/** Called after each image is saved/collected. */
	onTurn?: (img: GeneratedImage) => void | Promise<void>;
}

export interface GenerateResult {
	chatId: string;
	images: GeneratedImage[];
}

const DEFAULT_DELETE_CHAT = true;

/** Upload a ref image: file path, or raw bytes with optional name/mime. */
async function resolveRef(
	http: HttpClient,
	ref: RefImageInput,
	index: number,
	pushId: string,
): Promise<UploadedImage> {
	if (typeof ref === "string") return uploadImage(http, ref, pushId);
	return uploadImageData(http, ref.data, ref.name ?? `ref_${index}.png`, pushId, ref.mime);
}

/**
 * Gemini image generation client. Hides auth (cookies.json / browser sync),
 * token rotation, RPC payloads and image resolution behind one method.
 */
export class GeminiImageClient {
	private provider: CookieAuthProvider;
	private rpc: RpcClient;
	private http: HttpClient;

	constructor(cfg: AuthConfig, http?: HttpClient) {
		this.http = http ?? makeHttpClient();
		this.provider = new CookieAuthProvider(cfg, this.http);
		this.rpc = new RpcClient(this.provider);
	}

	get authState(): "ready" | "idle" {
		return this.provider.hasValidSession() ? "ready" : "idle";
	}

	/** One-shot image generation (single or multi-turn). */
	async generate(opts: GenerateOptions): Promise<GenerateResult> {
		const turns = typeof opts.turns === "string" ? [opts.turns] : opts.turns;
		if (turns.length === 0) throw new UsageError("At least one prompt is required");
		if (
			opts.output &&
			turns.length > 1 &&
			isFileOutput(opts.output) &&
			!opts.output.includes("%d")
		) {
			throw new UsageError(
				`Multi-turn output needs a %d placeholder in the path: "${opts.output}"`,
			);
		}
		const aspectRatio = opts.aspectRatio ? parseAspectRatio(opts.aspectRatio) : undefined;
		const stripMetadata = opts.stripMetadata ?? true;
		const removeWatermark = opts.removeWatermark ?? true;

		await this.provider.init();
		// Resolve the model before the first request: ids rotate per rollout, and
		// a stale header is rejected with a bare HTTP 400.
		await this.rpc.selectModel(opts.model);

		// resume a crashed pipeline's chat from the state file
		let convo: Convo | null = null;
		let clientToken = "";
		if (opts.resumeStateFile) {
			const state = loadState(opts.resumeStateFile);
			if (state?.chatId) {
				convo = { cid: state.chatId, rid: state.rid, rcid: state.rcid };
				clientToken = state.clientToken;
			}
		}

		// reference images are uploaded once and attached to the first turn
		const refs = opts.refImages ?? [];
		const attachments = refs.length
			? (
					await Promise.all(
						refs.map((ref, index) => resolveRef(this.http, ref, index, this.provider.pushId)),
					)
				).map((uploaded) => ({ storage: uploaded.storagePath, filename: uploaded.filename }))
			: undefined;

		const images: GeneratedImage[] = [];
		const chatId = convo?.cid ?? "";

		try {
			for (let turn = 0; turn < turns.length; turn++) {
				const prompt = aspectRatio ? withAspectHint(turns[turn]!, aspectRatio) : turns[turn]!;
				const result = await this.turn(prompt, {
					convo,
					clientToken,
					attachments: turn === 0 ? attachments : undefined,
					thinking: opts.thinking,
					aspectRatio,
				});
				clientToken = result.clientToken;
				if (result.convo) convo = result.convo;

				for (let index = 0; index < result.images.length; index++) {
					const image = result.images[index]!;
					const clean = removeWatermark ? await removeVisibleWatermark(image.data) : null;
					let data = clean ? clean.data : image.data;
					if (stripMetadata) data = stripPngMetadata(data);
					const meta = sniffImage(data);
					const path = opts.output
						? writeTo(opts.output, turn, index, result.images.length, meta.mime, data)
						: null;
					const generated: GeneratedImage = {
						data,
						mime: meta.mime,
						width: meta.width,
						height: meta.height,
						size: data.length,
						turn,
						index,
						chatId: convo?.cid ?? chatId,
						path,
						watermarkRemoved: clean?.removed,
					};
					images.push(generated);
					if (opts.onTurn) await opts.onTurn(generated);
				}

				if (opts.resumeStateFile && convo) {
					saveState(opts.resumeStateFile, {
						chatId: convo.cid,
						rid: convo.rid,
						rcid: convo.rcid,
						clientToken,
					});
				}
			}

			if (opts.deleteChat ?? DEFAULT_DELETE_CHAT) {
				await this.deleteChat(convo?.cid ?? chatId).catch(() => {});
			}
			if (opts.resumeStateFile) clearState(opts.resumeStateFile);
		} catch (err) {
			// keep the state file so a restart can resume the chat
			if (opts.resumeStateFile && convo) {
				saveState(opts.resumeStateFile, {
					chatId: convo.cid,
					rid: convo.rid,
					rcid: convo.rcid,
					clientToken,
				});
			}
			throw err;
		}

		return { chatId: convo?.cid ?? chatId, images };
	}

	/** Every model this account may select, discovered from the live session. */
	async models(): Promise<GeminiModel[]> {
		await this.provider.init();
		return this.rpc.models();
	}

	/** The model used for the next generation (null = account default). */
	get model(): GeminiModel | null {
		return this.rpc.model;
	}

	/** Delete a chat from the UI (GzXR5e + qWymEb). */
	async deleteChat(chatId: string): Promise<void> {
		await this.provider.init();
		await this.rpc.deleteConversation(chatId);
	}

	/** Re-sync auth (cookies + tokens). Call after a SessionExpiredError. */
	async refreshAuth(): Promise<void> {
		await this.provider.recover();
	}

	private async turn(
		prompt: string,
		state: {
			convo: Convo | null;
			clientToken: string;
			attachments?: Array<{ storage: string; filename: string }>;
			thinking?: boolean;
			aspectRatio?: AspectRatio;
		},
	): Promise<{
		images: Array<{ data: Buffer; meta: ImageMeta }>;
		convo: Convo | null;
		clientToken: string;
	}> {
		const raw = await this.rpc.streamGenerate({
			prompt,
			convo: state.convo,
			clientToken: state.clientToken || undefined,
			attachments: state.attachments,
			thinking: state.thinking,
		});
		const info = parseStream(raw.body.toString("utf8"));

		if (info.errorCode !== null) throw errorForCode(info.errorCode, this.rpc.model?.modelName);
		if (!info.chatId) {
			throw new GenerationFailedError(
				info.text
					? `Gemini returned no chat id: ${truncate(info.text, 400)}`
					: `StreamGenerate returned no chat metadata. Raw tail: ${raw.body.toString("utf8").slice(-400)}`,
			);
		}

		const convo: Convo = {
			cid: info.chatId,
			rid: info.replyId,
			rcid: info.candidateId,
		};

		const resolved: Array<{ data: Buffer; meta: ImageMeta }> = [];
		if (info.images.length > 0) {
			for (const ref of info.images) {
				resolved.push(await this.resolveGeneratedImage(ref, convo, state.aspectRatio));
			}
		} else if (info.legacy) {
			resolved.push(await this.resolveLegacyImage(info.legacy, convo, state.aspectRatio));
		} else {
			throw new ImageUnavailableError(
				info.text
					? `Gemini returned no image. Reply: ${truncate(info.text, 400)}`
					: "Gemini returned no image and no image marker (rate limit or policy refusal).",
			);
		}

		return { images: resolved, convo, clientToken: info.clientToken ?? "" };
	}

	private async resolveGeneratedImage(
		ref: GeneratedImageRef,
		convo: Convo,
		aspectRatio?: AspectRatio,
	): Promise<{ data: Buffer; meta: ImageMeta }> {
		const referer = `https://gemini.google.com/app/${convo.cid}`;
		const cookies = this.provider.downloadCookieHeader;

		// The StreamGenerate preview URL is the same asset the app downloads:
		// append `=s0` and follow the CDN redirects. This is the fast path.
		try {
			const image = await resolveImage(this.http, ref.url, cookies, {
				referer,
				aspectRatio,
				sourceWidth: ref.width,
				sourceHeight: ref.height,
			});
			return this.imageResult(image, ref.mime);
		} catch (previewError: unknown) {
			// Fall back to the c8o8Fe full-size RPC when the inline URL is stale.
			let root: string | null = null;
			for (let attempt = 0; attempt < 4; attempt++) {
				const response = await this.rpc.downloadImage({
					imageId: ref.imageId,
					cid: convo.cid,
					rid: convo.rid,
					rcid: convo.rcid,
				});
				root = extractGgUrl(response.body.toString("utf8"));
				if (root) break;
				await sleep(1500);
			}
			if (!root) {
				if (previewError instanceof ImageUnavailableError) throw previewError;
				throw new ImageUnavailableError(
					`Could not resolve the generated image: ${(previewError as Error).message}`,
					{ cause: previewError },
				);
			}
			const image = await resolveImage(this.http, root, cookies, {
				referer,
				aspectRatio,
				sourceWidth: ref.width,
				sourceHeight: ref.height,
			});
			return this.imageResult(image, ref.mime);
		}
	}

	private async resolveLegacyImage(
		ref: LegacyImageRef,
		convo: Convo,
		aspectRatio?: AspectRatio,
	): Promise<{ data: Buffer; meta: ImageMeta }> {
		let root: string | null = null;
		for (let attempt = 0; attempt < 8; attempt++) {
			const response = await this.rpc.downloadImageLegacy({
				signature: ref.signature,
				contentKey: ref.contentKey,
				cid: convo.cid,
				rid: convo.rid,
				rcid: convo.rcid,
			});
			root = extractGgUrl(response.body.toString("utf8"));
			if (root) break;
			await sleep(1500);
		}
		if (!root) {
			throw new ImageUnavailableError(
				"c8o8Fe never returned an image URL (signature expired or rate limit)",
			);
		}
		const referer = `https://gemini.google.com/app/${convo.cid}`;
		const image = await resolveImage(this.http, root, this.provider.downloadCookieHeader, {
			referer,
			aspectRatio,
		});
		return this.imageResult(image, "image/png");
	}

	private imageResult(
		image: { data: Buffer; mime: string },
		fallbackMime: string,
	): { data: Buffer; meta: ImageMeta } {
		const meta = sniffImage(image.data);
		return {
			data: image.data,
			meta: meta.mime === "application/octet-stream" ? { ...meta, mime: fallbackMime } : meta,
		};
	}
}

/**
 * The model picks its own pixel bucket, so ask for the ratio in the prompt
 * (better composition) and let the CDN crop enforce the exact dimensions.
 */
function withAspectHint(prompt: string, ratio: AspectRatio): string {
	const label = `${ratio.width}:${ratio.height}`;
	return `${prompt}\n\nAspect ratio: ${label}. Compose the image for a ${label} frame.`;
}

function errorForCode(code: number, model: string | undefined): GeminiError {
	const label = model ?? "the selected model";
	switch (code) {
		case 1037:
			return new UsageError(
				`Usage limit exceeded for ${label}. Switch models or wait for the quota to reset.`,
			);
		case 1050:
			return new GenerationFailedError(
				"The selected model is inconsistent with this conversation. Use the same model for every turn.",
			);
		case 1052:
			return new GenerationFailedError(
				`The model header for ${label} is invalid. Update gemini-imagegen and retry.`,
			);
		case 1060:
			return new GenerationFailedError(
				"Your IP address is temporarily blocked by Google. Use a different network or wait.",
			);
		case 1013:
			return new GenerationFailedError("Gemini returned a temporary error (1013). Retry shortly.");
		default:
			return new GenerationFailedError(`Gemini returned error code ${code}.`);
	}
}

function writeTo(
	path: string,
	turn: number,
	index: number,
	count: number,
	mime: string,
	data: Buffer,
): string {
	const suffix = count > 1 ? `_${index}` : "";
	if (!isFileOutput(path)) {
		const file = join(path, `img_${turn}${suffix}.${extFor(mime)}`);
		mkdirSync(path, { recursive: true });
		writeFileSync(file, data);
		return file;
	}
	const substituted = path.includes("%d") ? path.replaceAll("%d", String(turn)) : path;
	const absolute = resolve(insertSuffix(substituted, suffix));
	mkdirSync(dirname(absolute), { recursive: true });
	writeFileSync(absolute, data);
	return absolute;
}

function insertSuffix(path: string, suffix: string): string {
	if (suffix === "") return path;
	const ext = extname(path);
	return ext === "" ? `${path}${suffix}` : `${path.slice(0, -ext.length)}${suffix}${ext}`;
}

/**
 * Decide whether an output path is a file or a directory:
 * trailing separator -> directory; an existing path -> whatever it is;
 * otherwise a basename containing a dot (e.g. `img.png`, `img_%d.jpg`)
 * is a file, anything else is a new directory.
 */
function isFileOutput(path: string): boolean {
	if (path.endsWith("/") || path.endsWith("\\")) return false;
	try {
		return statSync(path).isFile();
	} catch {
		return basename(path).includes(".");
	}
}

function extFor(mime: string): string {
	const subtype = mime.split("/")[1];
	if (subtype === "jpeg") return "jpg";
	return subtype ?? "png";
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
