import { removeWatermarkFromBuffer } from "@pilio/gemini-watermark-remover/node";
import { PNG } from "pngjs";

export interface WatermarkRemoval {
	data: Buffer;
	removed: boolean;
	confidence: number;
}

/**
 * Remove Gemini's visible bottom-right sparkle.
 *
 * The watermark is baked into the generated asset (the full-size `c8o8Fe`
 * download carries it too), so this is a local pixel operation, not a URL
 * trick. The remover is best-effort: if no watermark is found, the original
 * buffer is returned byte-for-byte unchanged.
 *
 * This removes only the visible overlay. Google's invisible SynthID watermark
 * lives in the pixels and is unaffected.
 */
export async function removeVisibleWatermark(data: Buffer): Promise<WatermarkRemoval> {
	try {
		const result = await removeWatermarkFromBuffer(data, {
			mimeType: "image/png",
			decodeImageData(input) {
				const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
				const png = PNG.sync.read(Buffer.from(bytes));
				return {
					data: new Uint8ClampedArray(png.data),
					width: png.width,
					height: png.height,
				};
			},
			encodeImageData(imageData) {
				const out = new PNG({ width: imageData.width, height: imageData.height });
				out.data = Buffer.from(imageData.data);
				return PNG.sync.write(out, {
					colorType: 2,
					inputColorType: 6,
					inputHasAlpha: true,
				});
			},
		});
		if (!result.meta.applied) {
			return {
				data,
				removed: false,
				confidence: result.meta.detection.adaptiveConfidence ?? 0,
			};
		}
		return {
			data: Buffer.from(result.buffer),
			removed: true,
			confidence: result.meta.detection.adaptiveConfidence ?? 0,
		};
	} catch {
		return { data, removed: false, confidence: 0 };
	}
}
