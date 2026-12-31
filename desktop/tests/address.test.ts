import { describe, expect, test } from "bun:test";
import { externalUrl, needsSecureOverride, parseAddress, sameOrigin } from "../src/address.ts";

describe("parseAddress", () => {
  test("a bare host gets http:// and the default web port", () => {
    expect(parseAddress("meat.hydra-char.ts.net")).toEqual({ ok: true, origin: "http://meat.hydra-char.ts.net:7340" });
    expect(parseAddress("  localhost  ")).toEqual({ ok: true, origin: "http://localhost:7340" });
  });

  test("an explicit port is kept", () => {
    expect(parseAddress("100.101.102.103:9000")).toEqual({ ok: true, origin: "http://100.101.102.103:9000" });
    expect(parseAddress("[::1]:7341")).toEqual({ ok: true, origin: "http://[::1]:7341" });
  });

  test("an explicit scheme is kept without adding a port", () => {
    expect(parseAddress("https://shore.example.com")).toEqual({ ok: true, origin: "https://shore.example.com" });
    expect(parseAddress("http://localhost")).toEqual({ ok: true, origin: "http://localhost" });
  });

  test("the result is the origin, without path, query or case differences", () => {
    expect(parseAddress("HTTP://Meat:7340/workspace/nova/main?x=1#end")).toEqual({ ok: true, origin: "http://meat:7340" });
    expect(parseAddress("meat:7340/workspace")).toEqual({ ok: true, origin: "http://meat:7340" });
    expect(parseAddress("https://shore.example.com:443/")).toEqual({ ok: true, origin: "https://shore.example.com" });
  });

  test("empty, malformed and non-web addresses are refused with a reason", () => {
    const missing = "Enter the daemon's web address.";
    const invalid = "Invalid address.";
    const scheme = "Use an http:// or https:// address.";
    const credentials = "Do not include a username or password in the address. You will sign in on the next screen.";
    const refused: [string, string][] = [
      ["", missing], ["   ", missing], ["host:notaport", invalid], ["http://", invalid], ["ftp://host:7340", scheme], ["ws://host:7340", scheme],
      ["http://user:secret@host:7340", credentials], ["http://user@host:7340", credentials],
    ];
    for (const [input, message] of refused) expect(parseAddress(input)).toEqual({ ok: false, message });
  });
});

describe("needsSecureOverride", () => {
  test("plain HTTP to another machine needs the override", () => {
    expect(needsSecureOverride("http://meat.hydra-char.ts.net:7340")).toBe(true);
    expect(needsSecureOverride("http://192.168.1.20:7340")).toBe(true);
    expect(needsSecureOverride("http://localhost.example.com:7340")).toBe(true);
  });

  test("HTTPS and loopback addresses are already secure contexts", () => {
    for (const origin of ["https://shore.example.com", "http://localhost:7340", "http://shore.localhost:7340", "http://127.0.0.1:7340", "http://127.10.0.3:7340", "http://[::1]:7340"]) {
      expect(needsSecureOverride(origin)).toBe(false);
    }
  });
});

describe("externalUrl", () => {
  test("web and mail links can leave the app", () => {
    expect(externalUrl("https://example.com/a?b=c")).toBe("https://example.com/a?b=c");
    expect(externalUrl("http://example.com")).toBe("http://example.com/");
    expect(externalUrl("mailto:someone@example.com")).toBe("mailto:someone@example.com");
  });

  test("other schemes never reach the system opener", () => {
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "blob:http://meat:7340/1234", "data:text/html,hi", "smb://host/share", "not a url"]) {
      expect(externalUrl(url)).toBeNull();
    }
  });
});

describe("sameOrigin", () => {
  test("compares scheme, host and port", () => {
    expect(sameOrigin("http://meat:7340/workspace/nova", "http://meat:7340")).toBe(true);
    expect(sameOrigin("http://meat:7341/", "http://meat:7340")).toBe(false);
    expect(sameOrigin("https://meat:7340/", "http://meat:7340")).toBe(false);
    expect(sameOrigin("garbage", "http://meat:7340")).toBe(false);
  });
});
