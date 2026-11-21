# gemini-imagegen

Unofficial Gemini image generation client (web flow, no API key). Personal-use tool — it does not use the official API; it drives the same internal RPCs the Gemini web app uses, authenticated with your browser session.

## How auth works

The browser is **never launched or modified**. Your cookie database is read directly from disk (read-only copy) via [`@steipete/sweet-cookie`](https://github.com/steipete/sweet-cookie):

- browsers are selected by name and handed to sweet-cookie's own backends (auto profile discovery): `chrome`, `edge`, `firefox`, `safari` — plus `helium`, a Chromium fork that sweet-cookie can't discover, read through the chrome backend at its profile dir
- with no explicit browser, candidates are tried in order `chrome → helium → edge → firefox → safari`, and the first one with a complete auth pair wins (missing databases are skipped); an explicit `--browser` never falls back
- the preferred pair is `__Secure-1PSID` + `__Secure-1PSIDTS`; the `__Secure-3PSID` pair is a fallback
- RPC calls send **all** synced Google cookies. Sending only one pair makes Gemini treat the request as signed out and answer HTTP 400
- `__Secure-1PSIDTS` is refreshed through Google's `RotateCookies` endpoint when a session needs recovery; a failed rotation is not fatal
- requests use a Chrome 145 TLS/HTTP fingerprint (`impers`). Older/unknown fingerprints are rejected with a bare HTTP 400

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
npm test        # build + node:test unit tests
```

## Install as a dependency (no npm publish)

The package isn't published to npm — install it straight from this repo:

```bash
pnpm add git+https://github.com/akashdeep000/gemini-imagegen-unofficial-api.git
# npm: npm i git+https://github.com/akashdeep000/gemini-imagegen-unofficial-api.git
# pin a version: ...git#semver:^0.2.0   or   ...git#<commit-sha>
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
node dist/cli.js -p "a poster" --aspect-ratio 9:16 -o ./out
node dist/cli.js -p "a poster" --aspect-ratio 1:1 -o ./out
node dist/cli.js -p "a poster" --keep-metadata -o ./out
node dist/cli.js --list-models
```

`-o, --output` is optional: a directory writes `img_<turn>.<ext>` (and
`img_<turn>_<i>.<ext>` when a turn produces several images), a file path may use
`%d` for the turn index (required for multi-turn); omit it and nothing is written.

Options:

| Flag                          | Description                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-p, --prompt <text>`         | prompt (repeatable; multiple = consecutive turns in one chat)                                                                                                                     |
| `-r, --ref-image <file>`      | reference image attached to the first turn (repeatable)                                                                                                                           |
| `-o, --output <dir-or-file>`  | save location (optional): directory → `img_<turn>.<ext>`, file → `%d` for turn index                                                                                              |
| `-m, --model <name\|id>`      | model name, display name or hex id; omitted = the account default                                                                                                                 |
| `--aspect-ratio <W:H>`        | exact output ratio (`16:9`, `9:16`, `1:1`, …); adds a prompt hint and center-crops on the CDN                                                                                     |
| `--keep-metadata`             | keep PNG C2PA/EXIF/text chunks (stripped by default; needs `--keep-watermark`)                                                                                                    |
| `--keep-watermark`            | keep the visible Gemini sparkle (removed by default; SynthID is never removed)                                                                                                    |
| `--thinking`                  | request extended thinking, when the selected model supports it                                                                                                                    |
| `--list-models`               | print the models this account may select, then exit                                                                                                                               |
| `--auth-type <file\|browser>` | auth source: `browser` (default) reads your browser's cookies from disk; `file` loads a static cookies.json                                                                       |
| `--cookies <path>`            | cookies.json path for `--auth-type file` (default `~/.config/gemini-imagegen/cookies.json`)                                                                                       |
| `--browser <kind\|path>`      | browser name (`chrome`/`edge`/`firefox`/`safari`/`helium`), or an explicit profile dir; explicit = no fallback. Omitted → auto-detect `chrome → helium → edge → firefox → safari` |
| `--no-delete`                 | keep the chat in your Gemini UI after the batch                                                                                                                                   |
| `--state-file <path>`         | resume a crashed batch from a state file                                                                                                                                          |
| `--verbose`                   | print auth/browser resolution details                                                                                                                                             |
| `-v, --version`               | print the version                                                                                                                                                                 |

## Aspect ratio

There is **no aspect-ratio field** in the web `StreamGenerate` RPC (the field
some older write-ups mention is video-only). The model does respond to prompt
instructions, but it picks its own pixel bucket — e.g. a `1:1` request produced
`1024×1024`, a `9:16` request produced `768×1376`, and the default was
`1408×768`. Those are close, not exact.

`--aspect-ratio` therefore does two things:

1. appends a short hint to the prompt (`Aspect ratio: 9:16. Compose the image
for a 9:16 frame.`) so the model composes for the target shape;
2. rewrites the image CDN URL with `=w<width>-h<height>-c`, which makes Google
   center-crop the generated image to the largest exact box that fits inside
   the source. No local image library is used for the crop, and the result is
   never upscaled.

Example: `768×1376` + `9:16` → `768×1365`; `1408×768` + `16:9` → `1365×768`;
`1408×768` + `1:1` → `768×768`.

Because this is a center crop, keep important content away from the edges. If
composition matters, describe the framing in the prompt too.

## Watermark and metadata

The generated asset does contain a visible **Gemini sparkle** in the bottom-right
corner. It is baked into the pixels: the full-size `c8o8Fe` root, the
`=s0-d-I?alr=yes` download chain, and the `gg-dl` preview all carry it. No URL
in the web flow serves a clean version.

The client removes that visible sparkle by default with
[`@pilio/gemini-watermark-remover`](https://www.npmjs.com/package/@pilio/gemini-watermark-remover)
(reverse alpha blending plus adaptive residual cleanup). This is a local pixel
operation after download, not a different CDN asset. It is best-effort and only
targets the bottom-right corner; if your own artwork has a logo there, pass
`--keep-watermark`.

- `--keep-watermark` preserves the sparkle.
- The PNG also carries an invisible C2PA manifest (`caBX` / JUMBF chunks). It is
  stripped by default; `--keep-metadata` preserves it. Because watermark removal
  re-encodes the PNG, preserving C2PA requires `--keep-watermark` too.
- Neither mode removes **SynthID**. SynthID survives re-encoding, cropping, and
  resizing; only Google can verify or remove it.

## Library

```ts
import { GeminiImageClient, type GenerateResult } from "gemini-imagegen";

const client = new GeminiImageClient({ type: "browser" });

// `output` is optional — omit it and the images stay in memory (`path: null`)
const { chatId, images }: GenerateResult = await client.generate({
	turns: "a neon-lit cyberpunk street in the rain",
	output: "./out", // or "img_%d.png"
	aspectRatio: "16:9",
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
	/** Model name, display name or hex id; omitted = the account default. */
	model?: string;
	/** Extended thinking, when the selected model supports it. */
	thinking?: boolean;
	/** Exact output ratio (`"16:9"`, `"1:1"`, …); CDN center-crop, not an RPC field. */
	aspectRatio?: string;
	/** Drop PNG C2PA/EXIF/text chunks (default true; does not remove SynthID). */
	stripMetadata?: boolean;
	/** Remove the visible Gemini sparkle (default true; does not remove SynthID). */
	removeWatermark?: boolean;
	/** Delete the chat from the UI after the full batch succeeds (default true). */
	deleteChat?: boolean;
	/** Resume a chat from a state file written by a previous run. */
	resumeStateFile?: string;
	/** Called after each image is saved/collected. */
	onTurn?: (img: GeneratedImage) => void | Promise<void>;
}
```

### `GenerateResult` (output)

```ts
interface GenerateResult {
	chatId: string;
	images: GeneratedImage[]; // one per image; a turn may produce several
}

interface GeneratedImage {
	data: Buffer; // full image bytes — feed directly to ffmpeg / S3 / etc.
	mime: string;
	width: number;
	height: number;
	size: number;
	turn: number; // prompt index in the batch
	index: number; // image index within the turn (0 when only one)
	chatId: string;
	path: string | null; // written file, or null when `output` is omitted
	watermarkRemoved?: boolean; // visible sparkle removed (undefined when disabled)
}
```

### Standalone watermark removal

If you already have PNG bytes, the remover is exported directly:

```ts
import { removeVisibleWatermark } from "gemini-imagegen";

const { data, removed, confidence } = await removeVisibleWatermark(png);
```

It returns the original buffer unchanged when no watermark is detected, when
the input is not a PNG, or when removal fails.

## How image download works

1. `StreamGenerate` returns the inline `gg-dl/<token>` preview URL and the
   generated image id.
2. The client appends `=s0` (original size, PNG) or the aspect-crop suffix, then
   follows the CDN's 302 chain manually, re-sending cookies on every hop.
3. Only the 18 Google auth cookies the CDN accepts are sent. Sending the full
   browser jar (accounts-host cookies, `__Host-GAPS`, `_ga*`, COMPASS, …) makes
   the CDN answer 403 even though the same request with the subset succeeds.
4. If the inline URL is stale, the client falls back to the `c8o8Fe` RPC to get
   the full-size root URL, then downloads it the same way.
5. The downloaded asset still contains the visible sparkle, so the client
   removes it locally (default), then strips PNG metadata.

## Disclaimer

Unofficial and undocumented; Gemini can change its internal RPCs at any time. This is for personal use — respect Google's ToS and rate limits. Your Gemini chats may appear in your chat history unless `--no-delete` is passed.

## License

MIT
