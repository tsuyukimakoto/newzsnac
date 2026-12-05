import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Fetch } from "../sources/resolver.js";

export const KEYCHAIN_SERVICE = "com.tsuyukimakoto.newzsnac.local-llm";
export const KEYCHAIN_ACCOUNT = "api-key";

const execFileAsync = promisify(execFile);

export async function readLocalApiKey(): Promise<string> {
  let key: string;
  try {
    const { stdout } = await execFileAsync("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"], {
      encoding: "utf8", timeout: 60_000,
    });
    key = stdout.replace(/\n$/, "");
  } catch {
    throw new Error("Unable to read local LLM API key from Keychain");
  }
  return key;
}

export function authenticatedLocalFetch(fetcher: Fetch, loadKey: () => string | Promise<string> = readLocalApiKey): Fetch {
  return async (input, init) => {
    const key = await loadKey();
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("Invalid local LLM API key in Keychain");
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${key}`);
    return fetcher(input, { ...init, headers, redirect: "error" });
  };
}
