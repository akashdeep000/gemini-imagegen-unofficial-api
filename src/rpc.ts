import { randomUUID } from "node:crypto";
import { GeminiError, UsageError } from "./errors.js";
import {
	batchModelHeader,
	GET_USER_STATUS,
	modelHeader,
	resolveModel,
	type GeminiModel,
	type UserStatus,
} from "./models.js";
import {
	batchFreq,
	c8o8FePayload,
	deleteGzXR5ePayload,
	deleteQWymEbPayload,
	legacyC8o8FePayload,
	randomReqid,
	streamGenerateFreq,
	type AttachmentRef,
	type ConvoRef,
} from "./payloads.js";
import { parseUserStatus } from "./models.js";
import { FORM_CONTENT_TYPE, UA, type HttpResult } from "./transport.js";
import type { CookieAuthProvider } from "./auth/provider.js";

export const SG_URL =
	"https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate";
export const BE_URL = "https://gemini.google.com/_/BardChatUi/data/batchexecute";

export type Convo = ConvoRef;

/**
 * All internal RPC calls. One post() core: urlencoded f.req+at body, the
 * Google-internal jspb header family, incremental _reqid. Retry policy:
 * 400 = token rotation -> provider.recover() once -> retry.
 *
 * Model selection is resolved per session from GET_USER_STATUS, never
 * hardcoded: the model id in the jspb header changes per account and rollout.
 */
export class RpcClient {
	private reqid = randomReqid();
	private recovered = false;
	/** Stable per-client session id, appended to the model headers. */
	private readonly sessionId = randomUUID().toUpperCase();
	private selected: GeminiModel | null = null;
	private registry: GeminiModel[] | null = null;
	private account: number | null = null;

	constructor(private provider: CookieAuthProvider) {}

	private async post(
		url: string,
		params: Record<string, string>,
		fReq: string,
		opts: { sourcePath?: string; rpcids?: string } = {},
	): Promise<HttpResult> {
		const tokens = this.provider.tokensCache ?? (await this.ensureTokens());
		const reqParams = {
			...(opts.rpcids ? { rpcids: opts.rpcids } : {}),
			...(opts.sourcePath ? { "source-path": opts.sourcePath } : {}),
			bl: tokens.cfb2h,
			"f.sid": tokens.fdrfje,
			hl: this.provider.lang,
			_reqid: String(this.reqid),
			rt: "c",
			...params,
		};
		this.reqid += 100000;
		const uid = randomUUID().toUpperCase();
		const body = `f.req=${encodeURIComponent(fReq)}&at=${encodeURIComponent(tokens.snlm0e)}`;
		const res = await this.provider.httpClient.post(url, {
			params: reqParams,
			body,
			headers: this.requestHeaders(url, uid),
			timeoutSec: 450,
		});
		if (res.status === 400 && !this.recovered) {
			this.recovered = true;
			await this.provider.recover();
			await sleep(2000);
			return this.post(url, params, fReq, opts);
		}
		this.recovered = false;
		if (res.status !== 200) {
			throw new GeminiError(
				`RPC ${opts.rpcids ?? "StreamGenerate"} failed with HTTP ${res.status}: ${truncate(res.body.toString("utf8"), 200)}`,
			);
		}
		return res;
	}

	private async ensureTokens() {
		return this.provider.tokensCache ?? (await this.provider.init(), this.provider.tokensCache!);
	}

	private requestHeaders(url: string, uid: string): Record<string, string> {
		const isBatch = url === BE_URL;
		return {
			"User-Agent": UA,
			Accept: "*/*",
			"Content-Type": FORM_CONTENT_TYPE,
			Origin: "https://gemini.google.com",
			Referer: "https://gemini.google.com/",
			"X-Same-Domain": "1",
			...(isBatch
				? { "x-goog-ext-525001261-jspb": batchModelHeader(this.sessionId) }
				: this.selected !== null
					? { "x-goog-ext-525001261-jspb": modelHeader(this.selected, this.sessionId) }
					: {}),
			"x-goog-ext-525005358-jspb": `["${uid}",1]`,
			"x-goog-ext-73010989-jspb": "[0]",
			"x-goog-ext-73010990-jspb": "[0,0,0]",
			...(this.provider.cookieHeader ? { Cookie: this.provider.cookieHeader } : {}),
		};
	}

	/** Account status and every model this session may select (cached). */
	async models(force = false): Promise<GeminiModel[]> {
		if (this.registry === null || force) {
			const status = await this.userStatus();
			this.registry = status.models;
			this.account = status.accountStatus;
			if (this.registry.length === 0) {
				throw new GeminiError(
					"GET_USER_STATUS returned no models (the session is not signed in to Gemini)",
				);
			}
		}
		return this.registry;
	}

	/** Raw GET_USER_STATUS response, parsed. */
	async userStatus(): Promise<UserStatus> {
		const res = await this.post(BE_URL, {}, batchFreq(GET_USER_STATUS, "[]"), {
			rpcids: GET_USER_STATUS,
			sourcePath: "/app",
		});
		return parseUserStatus(res.body.toString("utf8"));
	}

	/**
	 * Choose the model for this client. `wanted` accepts a model name, display
	 * name or hex id; omitted means the account default (no model header, so
	 * Google picks its default).
	 */
	async selectModel(wanted?: string): Promise<GeminiModel | null> {
		const models = await this.models();
		if (wanted === undefined || wanted.trim() === "") {
			this.selected = null;
			return null;
		}
		const model = resolveModel(models, wanted);
		if (model === null) {
			throw new UsageError(
				`Unknown model "${wanted}". Available: ${models.map((m) => m.modelName).join(", ")}`,
			);
		}
		this.selected = model;
		return model;
	}

	/** The model currently used for headers, if one was selected. */
	get model(): GeminiModel | null {
		return this.selected;
	}

	/** Account status code from the last discovery call. */
	get accountStatus(): number | null {
		return this.account;
	}

	/** StreamGenerate: send a turn; returns raw response body. */
	async streamGenerate(opts: {
		prompt: string;
		convo?: Convo | null;
		clientToken?: string;
		attachments?: AttachmentRef[];
		uuid?: string;
		thinking?: boolean;
	}): Promise<HttpResult> {
		const fReq = streamGenerateFreq({
			prompt: opts.prompt,
			lang: this.provider.lang,
			convo: opts.convo ? { ...opts.convo, clientToken: opts.clientToken } : null,
			attachments: opts.attachments,
			uuid: opts.uuid,
			modelNumber: this.selected?.modelNumber,
			thinking: opts.thinking ? 2 : 1,
		});
		return this.post(SG_URL, {}, fReq);
	}

	/** c8o8Fe: resolve the full-res URL for a generated image. */
	async downloadImage(opts: {
		imageId: string;
		cid: string;
		rid: string;
		rcid: string;
	}): Promise<HttpResult> {
		return this.post(BE_URL, {}, batchFreq("c8o8Fe", c8o8FePayload(opts)), {
			rpcids: "c8o8Fe",
			sourcePath: "/app/" + opts.cid,
		});
	}

	/** Legacy c8o8Fe: signature + content key response shape. */
	async downloadImageLegacy(opts: {
		signature: string;
		contentKey: string;
		cid: string;
		rid: string;
		rcid: string;
	}): Promise<HttpResult> {
		return this.post(BE_URL, {}, batchFreq("c8o8Fe", legacyC8o8FePayload(opts)), {
			rpcids: "c8o8Fe",
			sourcePath: "/app/" + opts.cid,
		});
	}

	/** GzXR5e then qWymEb: delete the chat from the UI list. */
	async deleteConversation(cid: string): Promise<void> {
		await this.post(BE_URL, {}, batchFreq("GzXR5e", deleteGzXR5ePayload(cid)), {
			rpcids: "GzXR5e",
			sourcePath: "/app",
		});
		await sleep(500);
		await this.post(BE_URL, {}, batchFreq("qWymEb", deleteQWymEbPayload(cid)), {
			rpcids: "qWymEb",
			sourcePath: "/app",
		});
	}

	resetRecoveryFlag(): void {
		this.recovered = false;
	}
}

function truncate(s: string, n: number): string {
	return s.length > n ? s.slice(0, n) + "…" : s;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
