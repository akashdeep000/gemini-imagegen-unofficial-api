import { randomUUID } from "node:crypto";
import { GeminiError } from "./errors.js";
import {
	batchFreq,
	randomReqid,
	streamGenerateFreq,
	c8o8FePayload,
	deleteGzXR5ePayload,
	deleteQWymEbPayload,
} from "./payloads.js";
import { FORM_CONTENT_TYPE, UA, type HttpResult } from "./transport.js";
import type { CookieAuthProvider } from "./auth/provider.js";

export const SG_URL =
	"https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate";
export const BE_URL = "https://gemini.google.com/_/BardChatUi/data/batchexecute";

export interface Convo {
	cid: string;
	rid: string;
	rcId: string;
}

/**
 * All internal RPC calls. One post() core: urlencoded f.req+at body, the
 * Google-internal jspb header family, incremental _reqid. Retry policy:
 * 400 = token rotation -> provider.recover() once -> retry.
 */
export class RpcClient {
	private reqid = randomReqid();
	private recovered = false;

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
			headers: this.requestHeaders(uid),
			timeoutSec: 300,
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

	private requestHeaders(uid: string): Record<string, string> {
		return {
			"User-Agent": UA,
			Accept: "*/*",
			"Content-Type": FORM_CONTENT_TYPE,
			Origin: "https://gemini.google.com",
			Referer: "https://gemini.google.com/",
			"X-Same-Domain": "1",
			"x-goog-ext-525001261-jspb": `[1,null,null,null,"fbb127bbb056c959",null,null,0,[4,5,6,8],null,null,1,null,null,1,1,"${uid}"]`,
			"x-goog-ext-525005358-jspb": `["${uid}",1]`,
			"x-goog-ext-73010989-jspb": "[0]",
			"x-goog-ext-73010990-jspb": "[0,0,0]",
			...(this.provider.cookieHeader ? { Cookie: this.provider.cookieHeader } : {}),
		};
	}

	/** StreamGenerate: send a turn; returns raw response body. */
	async streamGenerate(opts: {
		prompt: string;
		convo?: Convo | null;
		clientToken?: string;
		attachments?: Array<{ storage: string; fname: string; mime: string }>;
		nonce?: string;
		uuid?: string;
	}): Promise<HttpResult> {
		const fReq = streamGenerateFreq({
			prompt: opts.prompt,
			lang: this.provider.lang,
			convo: opts.convo ? { ...opts.convo, clientToken: opts.clientToken } : null,
			attachments: opts.attachments,
			nonce: opts.nonce,
			uuid: opts.uuid,
		});
		return this.post(SG_URL, {}, fReq);
	}

	/** c8o8Fe: resolve the full-res URL for a generated image. */
	async c8o8Fe(opts: {
		signature: string;
		contentKey: string;
		convo: Convo;
		nonce?: string;
	}): Promise<HttpResult> {
		const payload = c8o8FePayload({
			signature: opts.signature,
			contentKey: opts.contentKey,
			cid: opts.convo.cid,
			rid: opts.convo.rid,
			rcId: opts.convo.rcId,
			nonce: opts.nonce,
		});
		return this.post(BE_URL, {}, batchFreq("c8o8Fe", payload), {
			rpcids: "c8o8Fe",
			sourcePath: "/app/" + opts.convo.cid,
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
	return new Promise((r) => setTimeout(r, ms));
}
