#!/usr/bin/env python3
"""
Standalone Gemini image-generation client.
Replicates the web app's internal StreamGenerate + c8o8Fe flow without a browser.

Reverse-engineered flow (see captures/FLOW.md):
  1. POST assistant.lamda.BardFrontendService/StreamGenerate with a 97-field
     f.req -> streamed frames containing the "$A..." image signature, the
     content key (http://googleusercontent.com/image_generation_content/N) and
     conversation ids (c_/r_/rc_).
  2. POST batchexecute?rpcids=c8o8Fe with that signature+content key+ids ->
     returns signed full-res URL (lh3.googleusercontent.com/gg/ACR...).
  3. The gg/ URL body is another URL; follow that -> 2.4MB PNG.

Typical progress: image server-side resolves a few seconds after StreamGenerate.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import random
import re
import secrets
import string
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

SG_URL = "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate"
BE_URL = "https://gemini.google.com/_/BardChatUi/data/batchexecute"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36"


def load_cookies(path: str) -> str:
    """Return the minimal static cookie set needed for a signed-in session.

    Empirically only the 3P auth pair (__Secure-3PSID + __Secure-3PSIDTS) on
    the google.com domain is required: page /app HTML then returns
    SNlM0e/FdrFJe/cfb2h. Same-named cookies from sibling domains (youtube.com,
    google.co.in) carry stale values and must be skipped, and extra cookies
    are optional so stale ones never cause accounts.google.com mismatch 400s.
    """
    MIN_AUTH = {"__Secure-3PSID", "__Secure-3PSIDTS"}
    parts = []
    for line in open(path):
        if line.startswith("#") or not line.strip():
            continue
        p = line.split("\t")
        if len(p) >= 7 and p[0].lstrip(".") == "google.com" and p[5] in MIN_AUTH:
            value = re.sub(r"[\x00-\x20\x7f]+", "", p[6])
            if value:
                parts.append(f"{p[5]}={value}")
    return "; ".join(parts) if parts else ""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class GeminiClient:
    def __init__(self, cookies_path, snlm0e=None, fdrfje=None, cfb2h=None, lang="en-GB"):
        self.cookies = load_cookies(cookies_path)
        self.snlm0e = snlm0e        # at= (SNlM0e token)
        self.fdrfje = fdrfje        # f.sid= (FdrFJe token)
        self.cfb2h = cfb2h          # bl=  (cfb2h build token)
        self.lang = lang
        self.reqid = random.randint(1, 999999)

    def fetch_tokens(self):
        """Load the app page and scrape fresh SNlM0e / FdrFJe / cfb2h tokens.

        Tokens rotate per page load; the page HTML usually embeds them as
        "<key>":"<value>" pairs. Some page variants omit SNlM0e, so retry a
        few loads before giving up. Returns dict with keys snlm0e/fdrfje/cfb2h.
        """
        for attempt in range(4):
            req = urllib.request.Request(
                "https://gemini.google.com/app",
                headers={"User-Agent": UA, "Cookie": self.cookies, "Accept-Language": "en-GB,en;q=0.9"},
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    html = r.read().decode("utf-8", errors="replace")
            except Exception:
                html = ""
            out = {}
            for key, attr in (("SNlM0e", "snlm0e"), ("FdrFJe", "fdrfje"), ("cfb2h", "cfb2h")):
                m = re.search(re.escape(key) + r'"\s*:\s*"([^"]+)"', html)
                if m:
                    out[attr] = m.group(1)
            if out.get("snlm0e") and out.get("fdrfje"):
                return out
            time.sleep(2)
        return out

    def ensure_tokens(self):
        if not (self.snlm0e and self.fdrfje and self.cfb2h):
            tok = self.fetch_tokens()
            self.snlm0e = tok.get("snlm0e", self.snlm0e)
            self.fdrfje = tok.get("fdrfje", self.fdrfje)
            self.cfb2h = tok.get("cfb2h", self.cfb2h)
            print("   tokens refreshed from page:", {k: (v[:14] + "...") if v else None for k, v in tok.items()})

    def _headers(self, **extra):
        uid = str(uuid.uuid4()).upper()
        h = {
            "User-Agent": UA,
            "Accept": "*/*",
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "Origin": "https://gemini.google.com",
            "Referer": "https://gemini.google.com/",
            "X-Same-Domain": "1",
            "x-goog-ext-525001261-jspb": f'[1,null,null,null,"fbb127bbb056c959",null,null,0,[4,5,6,8],null,null,1,null,null,1,1,"{uid}"]',
            "x-goog-ext-525005358-jspb": f'["{uid}",1]',
            "x-goog-ext-73010989-jspb": "[0]",
            "x-goog-ext-73010990-jspb": "[0,0,0]",
        }
        if self.cookies:
            h["Cookie"] = self.cookies
        h.update(extra)
        return h

    def _post(self, url, params, f_req):
        body = urllib.parse.urlencode({"f.req": f_req, "at": self.snlm0e})
        req = urllib.request.Request(
            url + "?" + urllib.parse.urlencode(params),
            data=body.encode("utf-8"),
            headers=self._headers(),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            # Session tokens rotate; a 400 "er" frame usually means the
            # scraped at/f.sid pair was invalidated mid-flight. Re-scrape and
            # retry before giving up.
            if e.code == 400 and not getattr(self, "_retried", False):
                self._retried = True
                tok = self.fetch_tokens()
                self.snlm0e = tok.get("snlm0e", self.snlm0e)
                self.fdrfje = tok.get("fdrfje", self.fdrfje)
                self.cfb2h = tok.get("cfb2h", self.cfb2h)
                print("   (tokens rotated; retrying after 400)")
                time.sleep(2)
                return self._post(url, params, f_req)
            self._retried = False
            raise

    def _batchexecute(self, rpcid, payload, source_path="/app"):
        """POST one batchexecute RPC (e.g. the conversation delete pair)."""
        f_req = json.dumps([[[rpcid, json.dumps(payload, ensure_ascii=False), None, "generic"]]])
        params = {
            "rpcids": rpcid,
            "source-path": source_path,
            "bl": self.cfb2h,
            "f.sid": self.fdrfje,
            "hl": self.lang,
            "_reqid": str(self.reqid),
            "rt": "c",
        }
        self.reqid += 100000
        return self._post(BE_URL, params, f_req)

    def delete_conversation(self, cid):
        """Delete the chat from the UI conversation list.

        Mirrors the browser's delete flow (recorded in
        captures/har/delete_chat.har): GzXR5e then qWymEb, both returning an
        empty result on success. Returns True if both RPCs returned 200.
        """
        self._batchexecute("GzXR5e", ["c_" + cid])
        time.sleep(0.5)
        self._batchexecute("qWymEb", ["c_" + cid, [1, None, 0, 1]])
        return True

    UPLOAD_URL = "https://push.clients6.google.com/upload/"
    PUSH_ID = "feeds/mcudyrk2a4khkz"
    CLIENT_PCTX = "CgcSBWjK7pYx"

    def upload_image(self, path):
        """Upload a local image via the Bard resumable upload endpoint.

        Returns the /contrib_service storage path to embed in StreamGenerate.
        No cookies required (recorded in captures/har/edit_with_ref.har):
        step 1 POSTs "File name: <basename>" with X-Goog-Upload-Command=start;
        step 2 POSTs the raw bytes with upload,finalize; the response body is
        the storage path.
        """
        data = open(path, "rb").read()
        fname = os.path.basename(path)
        base = {
            "Push-ID": GeminiClient.PUSH_ID,
            "X-Client-Pctx": GeminiClient.CLIENT_PCTX,
            "X-Tenant-Id": "bard-storage",
            "Referer": "https://gemini.google.com/",
            "User-Agent": UA,
        }
        req = urllib.request.Request(
            GeminiClient.UPLOAD_URL,
            data=b"File name: " + fname.encode(),
            headers={**base,
                "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": str(len(data)),
                "X-Goog-Upload-Protocol": "resumable",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=60) as r:
            upload_url = r.headers["X-Goog-Upload-URL"]
        req = urllib.request.Request(
            upload_url,
            data=data,
            headers={**base,
                "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
                "X-Goog-Upload-Command": "upload, finalize",
                "X-Goog-Upload-Offset": "0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.read().decode("utf-8", errors="replace")

    def generate(self, prompt, convo=None, client_token=None, attachments=None):
        """POST StreamGenerate; returns raw response text.

        convo: (c_id, r_id, rc_id) of an existing chat to continue, or None to
        start a new one. client_token is the "21" token from the previous turn.
        attachments: list of (storage_path, filename, mime) tuples from
        upload_image(), embedded in field[0][3] for image-reference edits.
        """
        inner = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "freq_template.json")))
        if attachments:
            # field[0][3] carries uploaded-image references (recorded in
            # captures/har/edit_with_ref.har): each attachment is
            # [[storage_path, 1, None, mime], filename, null*6, [0]]
            inner[0] = [prompt, 0, None, [[
                [storage, 1, None, mime], fname, None, None, None, None, None, None, [0]
            ] for storage, fname, mime in attachments], None, None, 0]
        else:
            inner[0] = [prompt, 0, None, None, None, None, 0]
        inner[1] = [self.lang]
        if convo:
            cid, rid, rc_id = convo
            inner[2] = ["c_" + cid, "r_" + rid, "rc_" + rc_id, None, None, None, None, None, None, client_token or ""]
        else:
            inner[2] = [None] * 10
        inner[3] = "!" + "".join(secrets.choice(string.ascii_letters + "0123456789") for _ in range(7)) + "NAAYSetiCMnpC" + base64.urlsafe_b64encode(secrets.token_bytes(1800)).decode().rstrip("=")
        inner[59] = str(uuid.uuid4()).upper()
        f_req = json.dumps([None, json.dumps(inner, ensure_ascii=False)], ensure_ascii=False)
        params = {
            "bl": self.cfb2h,
            "f.sid": self.fdrfje,
            "hl": self.lang,
            "_reqid": str(self.reqid),
            "rt": "c",
        }
        self.reqid += 100000
        return self._post(SG_URL, params, f_req)

    def resolve_c8o8fe(self, signature, content_key, cid, rid, rc_id, source_base):
        """POST batchexecute rpcids=c8o8Fe; returns full-res gg/ root URL string."""
        nonce = "".join(secrets.choice(string.ascii_lowercase + "0123456789") for _ in range(6))
        nonce3 = nonce * 3
        payload = [
            [
                [None, None, None, [None, None, None, None, None, signature]],
                [content_key, 0],
                None,
                [20, "", *([None] * 14), 0, None, "imagen_default.complaintflow"],
                None, None, None, None, None,
                nonce3,
            ],
            ["r_" + rid, "rc_" + rc_id, "c_" + cid, None, nonce3],
            1,
            0,
            1,
        ]
        f_req = json.dumps([[[
            "c8o8Fe",
            json.dumps(payload, ensure_ascii=False),
            None,
            "generic",
        ]]])
        params = {
            "rpcids": "c8o8Fe",
            "source-path": "/app/" + source_base,
            "bl": self.cfb2h,
            "f.sid": self.fdrfje,
            "hl": self.lang,
            "_reqid": str(self.reqid),
            "rt": "c",
        }
        self.reqid += 100000
        resp = self._post(BE_URL, params, f_req)
        m = re.search(r'https://lh3\.googleusercontent\.com/gg/[^\s"\\]+', resp)
        return m.group(0) if m else None

    @staticmethod
    def _hop_headers(cookies=""):
        """Header set matching what the browser sends on lh3 hop requests.

        fife differentiates clients: real browsers (HTTP/3, no Accept header,
        full sec-ch-ua family, Referer gemini.google.com, and the account
        cookies) get the full-res chain; anonymous clients get a preview
        variant URL that ends in 403.
        """
        h = {
            "Accept-Language": "en-US,en;q=0.9",
            "Referer": "https://gemini.google.com/",
            "User-Agent": UA,
            "sec-ch-ua": '"Not=A?Brand";v="99", "Google Chrome";v="151", "Chromium";v="151"',
            "sec-ch-ua-arch": '"x86"',
            "sec-ch-ua-bitness": '"64"',
            "sec-ch-ua-form-factors": '"Desktop"',
            "sec-ch-ua-full-version": '"151.0.7922.71"',
            "sec-ch-ua-full-version-list": '"Not=A?Brand";v="99.0.0.0", "Google Chrome";v="151.0.7922.71", "Chromium";v="151.0.7922.71"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-model": '""',
            "sec-ch-ua-platform": '"Linux"',
            "sec-ch-ua-platform-version": '""',
            "sec-ch-ua-wow64": "?0",
            "Accept": None,  # suppress default */* -- browser sends none
        }
        if cookies:
            h["Cookie"] = cookies
        return h

    def resolve_image_url_text(self, resp_root_url, cookies=""):
        """c8o8Fe returns a text/plain page whose body is the next URL (or a 3xx).

        Browser parity matters: fife serves the full-res chain (200 text/plain
        bodies, final =s0-d-I?alr=yes PNG) only to authenticated browser-like
        clients (HTTP/3, no Accept header, sec-ch-ua family + account cookies).
        Anonymous clients get a shorter preview URL that 403s, so the account
        cookies must be sent on every hop.
        """
        from curl_cffi import CurlHttpVersion
        from curl_cffi import requests as creq

        headers = GeminiClient._hop_headers(cookies=cookies)
        # The web app appends =s0-d-I?alr=yes to the c8o8Fe gg/ URL before
        # fetching; without it fife serves the =s512 preview variant chain.
        if not resp_root_url.endswith("=s0-d-I?alr=yes"):
            resp_root_url = resp_root_url + "=s0-d-I?alr=yes"
        cur = resp_root_url
        for _ in range(8):
            r = creq.get(
                cur,
                impersonate="chrome",
                headers=headers,
                allow_redirects=False,
                http_version=CurlHttpVersion.V3,
                timeout=120,
            )
            loc = r.headers.get("location", "")
            if r.status_code in (301, 302, 303, 307, 308) and loc:
                cur = loc
                continue
            ct = r.headers.get("content-type", "")
            if ct.startswith("image/"):
                return cur
            body = r.text.strip()
            if body.startswith("http"):
                cur = body.split("\n")[0].strip()
                continue
            print(f"unexpected at {cur}: [{r.status_code}] [{ct}] {body[:100]}")
            return None
        return None

    def download(self, url, out, follow=8, cookies=""):
        """Fetch the final image URL (multi-hop), saving bytes to out."""
        from curl_cffi import CurlHttpVersion
        from curl_cffi import requests as creq

        headers = GeminiClient._hop_headers(cookies=cookies)
        cur = url
        for _ in range(follow):
            r = creq.get(
                cur,
                impersonate="chrome",
                headers=headers,
                allow_redirects=False,
                http_version=CurlHttpVersion.V3,
                timeout=180,
            )
            loc = r.headers.get("location", "")
            if r.status_code in (301, 302, 303, 307, 308) and loc:
                cur = loc
                continue
            ct = r.headers.get("content-type", "")
            if ct.startswith("image/"):
                with open(out, "wb") as f:
                    f.write(r.content)
                return len(r.content), ct, cur
            body = r.text.strip()
            if body.startswith("http"):
                cur = body.split("\n")[0].strip()
                continue
            print("unexpected content-type", ct, "at", cur, body[:80])
            return None
        return None


def parse_artifacts(raw):
    """extract signature / content key / convo ids from StreamGenerate output."""
    frames = []
    for block in re.split(r"\n\d+\n", raw.strip()):
        frames.append(block)
    text = raw
    sig = re.findall(r"\$A[A-Za-z0-9_+/=-]+", text)
    ck = re.search(r"http://googleusercontent\.com/image_generation_content/\d+", text)
    cid = re.search(r'c_([0-9a-f]{16})', text)
    rid = re.search(r'r_([0-9a-f]{16})', text)
    rcke = re.search(r'rc_([0-9a-f]{16})', text)
    tok = re.search(r'\\"21\\":\[\\"([^\\"]+)\\"\]', text) or re.search(r'"21":\["([^"]+)"\]', text)
    return {
        "signature": sig[-1] if sig else None,
        "content_key": ck.group(0) if ck else None,
        "c_id": cid.group(1) if cid else None,
        "r_id": rid.group(1) if rid else None,
        "rc_id": rcke.group(1) if rcke else None,
        "client_token": tok.group(1) if tok else None,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", default="a red panda sitting in a bamboo forest, close up", nargs="+", help="one or more prompts, run in the same chat")
    ap.add_argument("--cookies", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "cookies.txt"))
    ap.add_argument("--out", default="generated_%d.png")
    ap.add_argument("--snlm0e", dest="snlm0e", help="SNlM0e token (at=). If omitted, auto-fetched from the page")
    ap.add_argument("--fdrfje", dest="fdrfje", help="FdrFJe token (f.sid=). If omitted, auto-fetched from the page")
    ap.add_argument("--cfb2h", dest="cfb2h", help="cfb2h build token (bl=). If omitted, auto-fetched from the page")
    ap.add_argument("--delete-chat", action="store_true", help="delete the conversation from the UI after the last image is saved (GzXR5e+qWymEb RPCs)")
    ap.add_argument("--ref-image", action="append", default=[], help="local image file to attach as reference (repeatable); uploads it and edits with the prompt")
    args = ap.parse_args()

    t_total = time.time()

    def step(name):
        print(f"   [{time.time() - t_total:5.1f}s]")

    c = GeminiClient(args.cookies, args.snlm0e, args.fdrfje, args.cfb2h)
    print(">> step 1: tokens ...")
    c.ensure_tokens()
    if not (c.snlm0e and c.fdrfje and c.cfb2h):
        print(f"!! FAIL step 1 (tokens): missing snlm0e={bool(c.snlm0e)} fdrfje={bool(c.fdrfje)} cfb2h={bool(c.cfb2h)}")
        print("   -> cookies are stale/rotated; re-export scripts/cookies.txt from the signed-in browser tab")
        sys.exit(1)
    print(f"   snlm0e={c.snlm0e[:35]}... fdrfje={c.fdrfje[:14]}... cfb2h={c.cfb2h}")

    convo = None
    client_token = None
    attachments = None
    if args.ref_image:
        print(">> step 1b: upload reference image(s) ...")
        attachments = []
        for p in args.ref_image:
            storage = c.upload_image(p)
            mime = "image/png" if p.lower().endswith(".png") else "image/jpeg"
            attachments.append((storage, os.path.basename(p), mime))
            print(f"   uploaded {os.path.basename(p)} -> {storage[:60]}...")
    for i, prompt in enumerate(args.prompt):
        print(f"\n== turn {i + 1}/{len(args.prompt)}: {prompt[:60]} ==")
        print(">> step 2: StreamGenerate ...")
        raw = c.generate(prompt, convo=convo, client_token=client_token, attachments=attachments)
        info = parse_artifacts(raw)
        for k, v in info.items():
            if k == "frame":
                continue
            print(f"   {k}: {(v[:38] + '...') if isinstance(v, str) and len(v) > 38 else v}")
        if not info["signature"] or not info["content_key"]:
            print("!! FAIL step 2 (StreamGenerate): missing signature/content_key")
            print("   -> rate limit or token rotation; raw tail:")
            print(raw[-800:])
            sys.exit(1)
        if info["client_token"]:
            client_token = info["client_token"]
        if convo is None and info["c_id"]:
            convo = (info["c_id"], info["r_id"], info["rc_id"])
            print("   (continuing this chat for later turns)")
        step("after StreamGenerate")

        # image is ready to download instantly after generation; no wait needed.
        # the gg/ URL is single-use and must be fetched within seconds.
        print(">> step 3: c8o8Fe batchexecute ...")
        root = None
        for attempt in range(8):
            root = c.resolve_c8o8fe(info["signature"], info["content_key"], info["c_id"], info["r_id"], info["rc_id"], info["c_id"])
            if root:
                print("   gg/ URL:", root[:110])
                break
            print(f"   (attempt {attempt + 1}: no URL yet, retrying in 2s)")
            time.sleep(2)

        if not root:
            print("!! FAIL step 3 (c8o8Fe): never returned an image URL")
            print("   -> signature expired or rate limit")
            sys.exit(1)
        step("after c8o8Fe")

        print(">> step 4: resolve text/plain hops ...")
        img_url = c.resolve_image_url_text(root, cookies=c.cookies)
        if not img_url:
            print("!! FAIL step 4 (hop resolution): could not resolve final image URL")
            print("   -> last hop likely 403/404 (single-use URL expired or fife rejected client)")
            sys.exit(1)
        print("   image URL:", img_url[:110])
        step("after hops")

        out = args.out % i if "%" in args.out else args.out
        print(">> step 5: download ...")
        res = c.download(img_url, out, cookies=c.cookies)
        if res is None:
            print("!! FAIL step 5 (download): image URL no longer served")
            sys.exit(1)
        sz, ct, final = res
        print(f"   saved {out}: {sz} bytes [{ct}]")
        print(f"   final URL: {final[:110]}")
        step("done")

    if args.delete_chat and convo:
        print(">> step 6: delete chat from UI ...")
        try:
            c.delete_conversation(convo[0])
            print(f"   deleted c_{convo[0]}")
        except Exception as e:
            print(f"!! delete failed: {e}")
        step("done")


if __name__ == "__main__":
    main()