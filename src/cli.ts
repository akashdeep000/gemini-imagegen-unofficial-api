#!/usr/bin/env node
import { parseArgs } from "node:util";
import { GeminiImageClient } from "./client.js";
import { DEFAULT_COOKIES_FILE } from "./auth/cookieFile.js";
import type { BrowserKind } from "./auth/browserSource.js";

const KNOWN_BROWSERS = new Set<string>(["chrome", "edge", "firefox", "safari", "helium"]);

/**
 * CLI mirroring scripts/gemini_gen.py:
 *   gemini-imagegen --prompt "a red panda in a bamboo forest" -o ./frames
 *   gemini-imagegen --prompt "edit this" --ref-image frog.png
 */

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		options: {
			prompt: { type: "string", multiple: true, short: "p" },
			"ref-image": { type: "string", multiple: true, short: "r" },
			output: { type: "string", short: "o" },
			"auth-type": { type: "string", default: "browser" },
			cookies: { type: "string", default: DEFAULT_COOKIES_FILE },
			browser: { type: "string" },
			"no-delete": { type: "boolean", default: false },
			"state-file": { type: "string" },
			verbose: { type: "boolean", default: false },
		},
		allowPositionals: true,
	});

	const prompts = [...(values.prompt ?? []), ...positionals];
	if (prompts.length === 0) {
		console.error("usage: gemini-imagegen -p <prompt> [-r <ref-image>] [-o <dir-or-file>]");
		process.exit(2);
	}

	const cfg =
		values["auth-type"] === "file"
			? { type: "file" as const, cookiesFile: values.cookies, onStateChange: logAuth }
			: {
					type: "browser" as const,
					cookiesFile: values.cookies,
					browser: {
						...(values.browser && !KNOWN_BROWSERS.has(values.browser)
							? { profileDir: values.browser }
							: {}),
						channel: KNOWN_BROWSERS.has(values.browser ?? "")
							? (values.browser as BrowserKind)
							: undefined,
						verbose: values.verbose,
					},
					onStateChange: logAuth,
				};

	const client = new GeminiImageClient(cfg);

	if (values.verbose) {
		console.log(`>> auth: ${values["auth-type"]}`);
	}
	const result = await client.generate({
		turns: prompts,
		refImages: values["ref-image"],
		output: values.output,
		deleteChat: !values["no-delete"],
		resumeStateFile: values["state-file"],
		onTurn: (img) => {
			console.log(
				`   img_${img.turn}: ${img.size} bytes [${img.mime}] ${img.width}x${img.height}` +
					(img.path ? ` -> ${img.path}` : ""),
			);
		},
	});
	console.log(`done: chat c_${result.chatId} (${result.images.length} image(s))`);
	if (values["no-delete"]) {
		console.log(`   chat kept (--no-delete): c_${result.chatId}`);
	}
}

function logAuth(state: string, detail?: string): void {
	console.log(`   [auth ${state}]${detail ? `: ${detail}` : ""}`);
}

main().catch((err: unknown) => {
	console.error(`!! ${(err as Error).message}`);
	process.exit(1);
});
