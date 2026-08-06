import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArtifacts, extractGgUrl } from "./artifacts.js";
import { CookieAuthProvider, type AuthConfig } from "./auth/provider.js";
import { GenerationFailedError, ImageUnavailableError, UsageError } from "./errors.js";
import { resolveImage } from "./hops.js";
import { sniffImage, type ImageMeta } from "./image.js";
import { RpcClient, type Convo } from "./rpc.js";
import { clearState, loadState, saveState } from "./state.js";
import { makeHttpClient, type HttpClient } from "./transport.js";
import { uploadImage, uploadImageData, type RefImageInput, type UploadedImage } from "./upload.js";

export interface GeneratedImage extends ImageMeta {
	/** Full image bytes — feed directly to ffmpeg / S3 / etc. */
	data: Buffer;
	size: number;
	turn: number;
	chatId: string;
	/** File written only when a save `path` was configured, else null. */
	path: string | null;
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
	/** Resume a chat from a state file written by a previous run. */
	resumeStateFile?: string;
	/** Called after each turn completes. */
	onTurn?: (img: GeneratedImage) => void | Promise<void>;
}

export interface GenerateResult {
	chatId: string;
	images: GeneratedImage[];
}

const DEFAULT_DELETE_CHAT = true;

/** Upload a ref image: file path, or raw bytes with optional name/mime. */
async function resolveRef(http: HttpClient, ref: RefImageInput, index: number): Promise<UploadedImage> {
	if (typeof ref === "string") return uploadImage(http, ref);
	return uploadImageData(http, ref.data, ref.name ?? `ref_${index}.png`, ref.mime);
}

/**
 * Gemini image generation client. Hides auth (cookies.json / browser sync),
 * token rotation, RPC payloads and the fife hop chain behind one method.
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

		await this.provider.init();

		// resume a crashed pipeline's chat from the state file
		let convo: Convo | null = null;
		let clientToken = "";
		if (opts.resumeStateFile) {
			const st = loadState(opts.resumeStateFile);
			if (st?.chatId) {
				convo = { cid: st.chatId, rid: st.rid, rcId: st.rcId };
				clientToken = st.clientToken;
			}
		}

		// reference images are uploaded once and attached to the first turn
		const refs = opts.refImages ?? [];
		const attachments = refs.length
			? (await Promise.all(refs.map((ref, i) => resolveRef(this.http, ref, i)))).map((u) => ({
					storage: u.storagePath,
					fname: u.filename,
					mime: u.mime,
				}))
			: undefined;

		const images: GeneratedImage[] = [];
		const chatId = convo?.cid ?? "";

		try {
			for (let i = 0; i < turns.length; i++) {
				const result = await this.turn(turns[i]!, {
					convo,
					clientToken,
					attachments: i === 0 ? attachments : undefined,
				});
				clientToken = result.clientToken;
				if (result.convo && !convo) convo = result.convo;

				let path: string | null = null;
				if (opts.output) {
					path = writeTo(opts.output, i, result.img.meta.mime, result.img.data);
				}

				const generated: GeneratedImage = {
					data: result.img.data,
					mime: result.img.meta.mime,
					width: result.img.meta.width,
					height: result.img.meta.height,
					size: result.img.data.length,
					turn: i,
					chatId: convo?.cid ?? chatId,
					path,
				};
				images.push(generated);
				if (opts.onTurn) await opts.onTurn(generated);

				if (opts.resumeStateFile && convo) {
					saveState(opts.resumeStateFile, {
						chatId: convo.cid,
						rid: convo.rid,
						rcId: convo.rcId,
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
					rcId: convo.rcId,
					clientToken,
				});
			}
			throw err;
		}

		return { chatId: convo?.cid ?? chatId, images };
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
			attachments?: Array<{ storage: string; fname: string; mime: string }>;
		},
	): Promise<{ img: { data: Buffer; meta: ImageMeta }; convo: Convo | null; clientToken: string }> {
		// StreamGenerate -> artifacts
		const raw = await this.rpc.streamGenerate({
			prompt,
			convo: state.convo,
			clientToken: state.clientToken || undefined,
			attachments: state.attachments,
		});
		const info = parseArtifacts(raw.body.toString("utf8"));
		if (!info.signature || !info.contentKey || !info.cId || !info.rId || !info.rcId) {
			throw new GenerationFailedError(
				`StreamGenerate returned no image signature/content key (rate limit or token rotation). Raw tail: ${raw.body.toString("utf8").slice(-400)}`,
			);
		}
		const convo: Convo = { cid: info.cId, rid: info.rId, rcId: info.rcId };

		// c8o8Fe: resolve full-res URL (server-side generation lags a few seconds)
		let root: string | null = null;
		for (let attempt = 0; attempt < 8; attempt++) {
			const resp = await this.rpc.c8o8Fe({
				signature: info.signature,
				contentKey: info.contentKey,
				convo,
			});
			root = extractGgUrl(resp.body.toString("utf8"));
			if (root) break;
			await sleep(2000);
		}
		if (!root) {
			throw new ImageUnavailableError(
				"c8o8Fe never returned an image URL (signature expired or rate limit)",
			);
		}

		// hop chain -> bytes
		const img = await resolveImage(this.http, root, this.provider.cookieHeader);
		const meta = sniffImage(img.data);

		return { img: { data: img.data, meta }, convo, clientToken: info.clientToken ?? "" };
	}
}

function writeTo(path: string, turn: number, mime: string, data: Buffer): string {
	if (!isFileOutput(path)) {
		const p = join(path, `img_${turn}.${extFor(mime)}`);
		mkdirSync(path, { recursive: true });
		writeFileSync(p, data);
		return p;
	}
	const p = path.includes("%d") ? path.replace("%d", String(turn)) : path;
	const abs = resolve(p);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, data);
	return abs;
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
	const m = mime.split("/")[1];
	if (m === "jpeg") return "jpg";
	return m ?? "png";
}

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}
