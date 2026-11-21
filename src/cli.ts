#!/usr/bin/env node
import { parseArgs } from "node:util";
import { GeminiImageClient } from "./client.js";
import { DEFAULT_COOKIES_FILE } from "./auth/cookieFile.js";
import type { BrowserKind } from "./auth/browserSource.js";

const KNOWN_BROWSERS = new Set<string>(["chrome", "edge", "firefox", "safari", "helium"]);
const VERSION = "0.2.0";

/**
 * CLI:
 *   gemini-imagegen --prompt "a red panda in a bamboo forest" -o ./frames
 *   gemini-imagegen --prompt "edit this" --ref-image frog.png
 *   gemini-imagegen --list-models
 */

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		options: {
			prompt: { type: "string", multiple: true, short: "p" },
			"ref-image": { type: "string", multiple: true, short: "r" },
			output: { type: "string", short: "o" },
			model: { type: "string", short: "m" },
			"aspect-ratio": { type: "string" },
			"keep-metadata": { type: "boolean", default: false },
			"keep-watermark": { type: "boolean", default: false },
			"list-models": { type: "boolean", default: false },
			"auth-type": { type: "string", default: "browser" },
			cookies: { type: "string", default: DEFAULT_COOKIES_FILE },
			browser: { type: "string" },
			thinking: { type: "boolean", default: false },
			"no-delete": { type: "boolean", default: false },
			"state-file": { type: "string" },
			verbose: { type: "boolean", default: false },
			version: { type: "boolean", short: "v", default: false },
		},
		allowPositionals: true,
	});

	if (values.version) {
		console.log(`gemini-imagegen ${VERSION}`);
		return;
	}

	const prompts = [...(values.prompt ?? []), ...positionals];
	if (prompts.length === 0 && !values["list-models"]) {
		console.error(
			"usage: gemini-imagegen -p <prompt> [-r <ref-image>] [-o <dir-or-file>] [-m <model>] " +
				"[--aspect-ratio 16:9] [--keep-watermark] [--keep-metadata]",
		);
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

	if (values["list-models"]) {
		const models = await client.models();
		for (const model of models) {
			console.log(
				`${model.modelName}\t${model.displayName}\t${model.modelId}\tmodelNumber=${model.modelNumber}`,
			);
		}
		return;
	}

	if (values["keep-metadata"] && !values["keep-watermark"]) {
		console.error(
			"   [warn] watermark removal re-encodes the PNG; C2PA metadata will be dropped (use --keep-watermark to preserve it)",
		);
	}

	const result = await client.generate({
		turns: prompts,
		refImages: values["ref-image"],
		output: values.output,
		model: values.model,
		thinking: values.thinking,
		aspectRatio: values["aspect-ratio"],
		stripMetadata: !values["keep-metadata"],
		removeWatermark: !values["keep-watermark"],
		deleteChat: !values["no-delete"],
		resumeStateFile: values["state-file"],
		onTurn: (img) => {
			console.log(
				`   img_${img.turn}${img.index > 0 ? `_${img.index}` : ""}: ${img.size} bytes [${img.mime}] ` +
					`${img.width}x${img.height}` +
					(img.path ? ` -> ${img.path}` : ""),
			);
			if (!values["keep-watermark"] && img.watermarkRemoved === false) {
				console.error("   [warn] no visible watermark detected; image left unchanged");
			}
		},
	});
	const model = client.model;
	console.log(
		`done: chat ${result.chatId} (${result.images.length} image(s)` +
			(model ? `, model ${model.modelName}` : "") +
			")",
	);
	if (values["no-delete"]) {
		console.log(`   chat kept (--no-delete): ${result.chatId}`);
	}
}

function logAuth(state: string, detail?: string): void {
	console.log(`   [auth ${state}]${detail ? `: ${detail}` : ""}`);
}

main().catch((err: unknown) => {
	console.error(`!! ${(err as Error).message}`);
	process.exit(1);
});
