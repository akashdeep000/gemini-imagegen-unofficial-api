/**
 * Regex parsers over the raw StreamGenerate / batchexecute response bodies.
 * Ports of scripts/gemini_gen.py parse_artifacts() + the gg/ URL regex.
 */

export interface Artifacts {
	signature: string | null;
	contentKey: string | null;
	cId: string | null;
	rId: string | null;
	rcId: string | null;
	/** Next-turn "21" client token (escaped variant appears in raw frames). */
	clientToken: string | null;
}

const SIG_RE = /\$A[A-Za-z0-9_+/=-]+/g;
const CK_RE = /http:\/\/googleusercontent\.com\/image_generation_content\/\d+/;
const CID_RE = /c_([0-9a-f]{16})/;
const RID_RE = /r_([0-9a-f]{16})/;
const RCID_RE = /rc_([0-9a-f]{16})/;
// the "21" token arrives with varying levels of escaping depending on the
// frame nesting: "21":["x"], \"21\":[\"x\"], or \\\"21\\\":[\\\"x\\\"\\]
const TOKEN_RES: RegExp[] = [
	/"21":\["([^"]+)"\]/,
	new RegExp(String.raw`\\"21\\":\[\\"([^\\"]+)\\"\\\]`),
	new RegExp(String.raw`\\\\"21\\\\":\[\\\\"([^\\\\"]+)\\\\\"\\\\\]`),
];
const GG_URL_RE = /https:\/\/lh3\.googleusercontent\.com\/gg\/[^\s"\\]+/;

export function parseArtifacts(raw: string): Artifacts {
	const sig = [...raw.matchAll(SIG_RE)].map((m) => m[0]);
	const ck = raw.match(CK_RE);
	const cid = raw.match(CID_RE);
	const rid = raw.match(RID_RE);
	const rc = raw.match(RCID_RE);
	let clientToken: string | null = null;
	for (const re of TOKEN_RES) {
		const m = raw.match(re);
		if (m?.[1]) {
			clientToken = m[1];
			break;
		}
	}
	return {
		signature: sig.length ? (sig[sig.length - 1] ?? null) : null,
		contentKey: ck?.[0] ?? null,
		cId: cid?.[1] ?? null,
		rId: rid?.[1] ?? null,
		rcId: rc?.[1] ?? null,
		clientToken,
	};
}

/** First full-res gg/ root URL in a c8o8Fe batchexecute response. */
export function extractGgUrl(raw: string): string | null {
	const m = raw.match(GG_URL_RE);
	return m ? m[0] : null;
}
