import { ImageUnavailableError } from "./errors.js";
import { UA, type HttpClient, type HttpResult } from "./transport.js";

/**
 * fife hop chain: the c8o8Fe gg/ URL is a text/plain page whose body is the
 * next URL; following the chain (max 8 hops) eventually yields the image
 * bytes. Browser parity: HTTP/3, no Accept header, full sec-ch-ua family,
 * account cookies on every hop. The web app appends =s0-d-I?alr=yes to the
 * root URL or fife serves the =s512 preview variant.
 */

const HOP_HEADERS = (cookies: string): Record<string, string> => ({
	"Accept-Language": "en-US,en;q=0.9",
	Referer: "https://gemini.google.com/",
	"User-Agent": UA,
	"sec-ch-ua": '"Not=A?Brand";v="99", "Google Chrome";v="151", "Chromium";v="151"',
	"sec-ch-ua-arch": '"x86"',
	"sec-ch-ua-bitness": '"64"',
	"sec-ch-ua-form-factors": '"Desktop"',
	"sec-ch-ua-full-version": '"151.0.7922.71"',
	"sec-ch-ua-full-version-list":
		'"Not=A?Brand";v="99.0.0.0", "Google Chrome";v="151.0.7922.71", "Chromium";v="151.0.7922.71"',
	"sec-ch-ua-mobile": "?0",
	"sec-ch-ua-model": '""',
	"sec-ch-ua-platform": '"Linux"',
	"sec-ch-ua-platform-version": '""',
	"sec-ch-ua-wow64": "?0",
	...(cookies ? { Cookie: cookies } : {}),
});

/** Follow the hop chain until an image body is found; returns the image bytes. */
export async function resolveImage(
	http: HttpClient,
	rootUrl: string,
	cookies: string,
	maxHops = 8,
): Promise<{ data: Buffer; mime: string; finalUrl: string }> {
	let cur = rootUrl.endsWith("=s0-d-I?alr=yes") ? rootUrl : rootUrl + "=s0-d-I?alr=yes";
	for (let i = 0; i < maxHops; i++) {
		let res: HttpResult;
		try {
			res = await http.get(cur, {
				headers: HOP_HEADERS(cookies),
				redirects: false,
				httpVersion: "3",
				timeoutSec: 180,
			});
		} catch (err: unknown) {
			throw new ImageUnavailableError(
				`Hop ${i} request failed at ${cur}: ${(err as Error).message}`,
				{
					cause: err,
				},
			);
		}
		const loc = res.headers["location"];
		if (res.status >= 300 && res.status < 400 && loc) {
			cur = loc;
			continue;
		}
		const ct = res.headers["content-type"] ?? "";
		if (ct.startsWith("image/")) {
			return { data: res.body, mime: ct, finalUrl: cur };
		}
		const text = res.body.toString("utf8").trim();
		if (text.startsWith("http")) {
			cur = text.split("\n")[0]!.trim();
			continue;
		}
		throw new ImageUnavailableError(
			`Hop ${i} unexpected at ${cur}: [${res.status}] [${ct}] ${text.slice(0, 120)}`,
		);
	}
	throw new ImageUnavailableError(`Hop chain exceeded ${maxHops} hops`);
}
