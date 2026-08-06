# gemini-imagegen

Unofficial Gemini image generation client (web flow, no API key). Personal-use tool — does not use the official API; it drives the same internal RPCs the Gemini web app uses, authenticated with your browser session.

## How auth works

The browser is **never launched or modified**. Your cookie database is read directly from disk (read-only copy) via [`@steipete/sweet-cookie`](https://github.com/steipete/sweet-cookie):

- browsers are selected by name and handed to sweet-cookie's own backends (auto profile discovery): `chrome`, `edge`, `firefox`, `safari` — plus `helium`, a Chromium fork that sweet-cookie can't discover, read through the chrome backend at its profile dir
- with no explicit browser, candidates are tried in order `chrome → helium → edge → firefox → safari`, and the first one with a complete `__Secure-3PSID` pair wins (missing databases are skipped); an explicit `--browser` never falls back
- decrypts the `__Secure-3PSID` cookie pair (v10 + v11 keyring schemes)
- as a generic fallback, the v11 keyring key labeled "Chromium Safe Storage" (the entry Chromium forks like Helium use) is fetched once via `secret-tool` and passed through sweet-cookie's env override — inert when no such entry exists

Your browser can stay open while the CLI runs. No windows, no profile writes, no session loss.

## Requirements

- Node.js >= 22.5
- Linux (keyring v11 decryption uses `secret-tool`)
- a browser profile logged into https://gemini.google.com

## Install / build

```bash
npm install
npm run build   # tsup + d.ts via tsc
npm run typecheck
```

## Install as a dependency (no npm publish)

The package isn't published to npm — install it straight from this repo:

```bash
pnpm add git+https://github.com/akashdeep000/gemini-imagegen-unofficial-api.git
# npm: npm i git+https://github.com/akashdeep000/gemini-imagegen-unofficial-api.git
# pin a version: ...git#semver:^0.1.0   or   ...git#<commit-sha>
```

`dist/` is gitignored, so the repo ships a `prepare` script that builds it on
install. With pnpm ≥ 11 the build script must be allowed explicitly in the
consumer's `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  gemini-imagegen@https://codeload.github.com/akashdeep000/gemini-imagegen-unofficial-api/tar.gz/<sha>: true
```

## CLI

```bash
node dist/cli.js -p "a red panda in a bamboo forest" -o ./frames
node dist/cli.js -p "edit this" --ref-image frog.png -o ./out
node dist/cli.js -p "hello" -o "img_%d.png"
```

`-o, --output` is optional: a directory writes `img_<turn>.<ext>`, a file path may use
`%d` for the turn index (required for multi-turn); omit it and nothing is written.

Options:

| Flag                          | Description                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `-p, --prompt <text>`         | prompt (repeatable; multiple = consecutive turns in one chat)                                               |
| `-r, --ref-image <file>`      | reference image attached to the first turn (repeatable)                                                     |
| `-o, --output <dir-or-file>`  | save location (optional): directory → `img_<turn>.<ext>`, file → `%d` for turn index                        |
| `--auth-type <file\|browser>` | auth source: `browser` (default) reads your browser's cookies from disk; `file` loads a static cookies.json |
| `--cookies <path>`            | cookies.json path for `--auth-type file` (default `~/.config/gemini-imagegen/cookies.json`)                 |
| `--browser <kind\|path>`      | browser name (`chrome`/`edge`/`firefox`/`safari`/`helium`), or an explicit profile dir; explicit = no fallback. Omitted → auto-detect `chrome → helium → edge → firefox → safari` |
| `--no-delete`                 | keep the chat in your Gemini UI after the batch                                                             |
| `--state-file <path>`         | resume a crashed batch from a state file                                                                    |
| `--verbose`                   | print auth/browser resolution details                                                                       |

## Library

```ts
import { GeminiImageClient, type GenerateResult } from "gemini-imagegen";

const client = new GeminiImageClient({ type: "browser" });

// `output` is optional — omit it and the images stay in memory (`path: null`)
const { chatId, images }: GenerateResult = await client.generate({
	turns: "a neon-lit cyberpunk street in the rain",
	output: "./out", // or "img_%d.png"
	deleteChat: true,
});
```

### `GenerateOptions` (input)

```ts
// a reference image is either a local file path...
type RefImageInput =
	| string
	// ...or raw bytes (name derives the mime; both overridable)
	| {
			data: Buffer;
			name?: string; // upload filename, default "ref_<i>.png"
			mime?: string; // override the MIME type
	  };

interface GenerateOptions {
	/** One prompt, or several: consecutive turns in the same chat. */
	turns: string | string[];
	/** Reference images attached to the first turn (repeatable): file path or raw bytes. */
	refImages?: RefImageInput[];
	/**
	 * Optional save location (mirrors the CLI `--output` flag):
	 * a directory (existing, or trailing `/`) writes `img_<turn>.<ext>`;
	 * a file path may contain `%d` for the turn index (required for multi-turn);
	 * omitted — images stay in memory (`path: null`).
	 */
	output?: string;
	/** Delete the chat from the UI after the full batch succeeds (default true). */
	deleteChat?: boolean;
	/** Resume a chat from a state file written by a previous run. */
	resumeStateFile?: string;
	/** Called after each turn completes. */
	onTurn?: (img: GeneratedImage) => void | Promise<void>;
}
```

### `GenerateResult` (output)

```ts
interface GenerateResult {
	chatId: string;
	images: GeneratedImage[]; // one per turn
}

interface GeneratedImage {
	data: Buffer; // full image bytes — feed directly to ffmpeg / S3 / etc.
	mime: string;
	width: number;
	height: number;
	size: number;
	turn: number;
	chatId: string;
	path: string | null; // written file, or null when `output` is omitted
}
```

## Disclaimer

Unofficial and undocumented; Gemini can change its internal RPCs at any time. This is for personal use — respect Google's ToS and rate limits. Your Gemini chats may appear in your chat history unless `--no-delete` is passed.

## License

MIT
