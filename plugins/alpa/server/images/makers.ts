import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { ACCOUNT_KEY } from "../../shared/accounts/contracts.js";
import { KIND_LABEL } from "../../shared/accounts/names.js";
import type { ImageKind } from "../../shared/images/contracts.js";
import { geminiHome } from "../accounts/gemini-home.js";
import { agyCommand } from "../accounts/google.js";
import type { AlpaHost } from "../accounts/host.js";
import { cliCommand, codexHome, loginEnv, providerEnv } from "../accounts/logins.js";
import { isDefaultAccount, type Account, type AccountStore } from "../accounts/store.js";
import { makeCodexImage } from "./codex.js";
import { makeGoogleImage } from "./google.js";
import type { ImageRequest, Outcome } from "./outcome.js";

type Paseo = PluginHandlerContext["paseo"];
type Metadata = Readonly<Record<string, unknown>>;

/** What was made, and the account that made it, as the user knows it. */
export interface Made {
  bytes: Uint8Array;
  account: string;
  kind: ImageKind;
}

export interface MakersDeps {
  store: Pick<AccountStore, "accounts" | "reading" | "limitedUntil" | "folder" | "uses">;
  env: NodeJS.ProcessEnv;
  host(): AlpaHost | null;
  /** Whose accounts are asked first. */
  readFirst(): Promise<ImageKind>;
  /** Whether the login agy keeps in the system's credential store is there. */
  isAgySignedIn(account: Account): Promise<boolean>;
  makeGoogle?: typeof makeGoogleImage;
  makeCodex?: typeof makeCodexImage;
  now?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

/** What each tool takes. A request beyond it goes to the other kind, or the agent hears why not. */
const TAKES: Record<ImageKind, { starts: number; formats: readonly string[]; clear: boolean }> = {
  google: { starts: 3, formats: ["png", "jpg", "webp"], clear: false },
  codex: { starts: 5, formats: ["png", "jpg", "webp", "gif"], clear: true },
};
export const MOST_STARTS = Math.max(...Object.values(TAKES).map(({ starts }) => starts));

/** A failure that may pass is asked again on the same account, after these, then on the next. */
const AGAIN_MS = [2_000, 8_000];
/** A try this long is one its CLI repeated by itself: agy does for two and a half minutes. */
const LONG_TRY_MS = 60_000;
/** Asking agy starts it: a "no" is believed this long, a "yes" until an image says otherwise. */
const SIGNED_OUT_MS = 10 * 60_000;
/** agy's session runs on a Gemini model, so a limit of those binds it. */
const GOOGLE_MODEL = "gemini-flash";

const loginSchema = z.object({
  tokens: z.object({ id_token: z.string().nullish() }).nullish(),
});
const claimsSchema = z.object({
  "https://api.openai.com/auth": z.object({ chatgpt_plan_type: z.string().nullish() }).nullish(),
});

interface Maker {
  account: Account;
  kind: ImageKind;
  make(request: ImageRequest, signal: AbortSignal): Promise<Outcome>;
}

/**
 * The user's Google and ChatGPT accounts, asked in turn for an image: the kind the user puts first,
 * and within a kind the chat's own account, then the others as they are listed. The agent never
 * picks one, and hears of no usage: only that an image was made, or why none could be.
 */
export class ImageMakers {
  private readonly deps: Required<MakersDeps>;
  /** A limit of images binds no turn, so it is known here only. */
  private readonly resting = new Map<string, number>();
  private agy: { signedIn: boolean; at: number } | null = null;

  constructor(deps: MakersDeps) {
    this.deps = {
      makeGoogle: makeGoogleImage,
      makeCodex: makeCodexImage,
      now: Date.now,
      wait: (ms, signal) => sleep(ms, undefined, { signal }),
      ...deps,
    };
  }

  /** Whether an account can make images: decided on the logins, never on the usage left. */
  async exist(paseo: Paseo, metadata: Metadata): Promise<boolean> {
    return (await this.list(paseo, metadata)).length > 0;
  }

  async make(
    paseo: Paseo,
    metadata: Metadata,
    request: ImageRequest,
    signal: AbortSignal,
  ): Promise<Made | { problem: string }> {
    const why: string[] = [];
    let back = Infinity;
    for (const maker of await this.list(paseo, metadata)) {
      const { account, kind } = maker;
      const name = await this.nameOf(account);
      const lack = lackOf(kind, request);
      if (lack) {
        why.push(`${name} ${lack}`);
        continue;
      }
      const until = await this.restsUntil(account);
      if (until !== null) {
        back = Math.min(back, until);
        why.push(`${name} is at its limit`);
        continue;
      }
      const outcome = await this.ask(maker, request, signal);
      switch (outcome.kind) {
        case "made":
          return { bytes: outcome.bytes, account: name, kind };
        case "refused": {
          const what = request.start.length > 0 ? "description or its images" : "description";
          return { problem: `The image model refused this ${what}: ${outcome.why}` };
        }
        case "limit":
          if (outcome.until !== null) {
            this.resting.set(account.id, outcome.until);
            back = Math.min(back, outcome.until);
          }
          why.push(`${name} is at its limit`);
          break;
        default:
          if (isDefaultAccount(account) && kind === "google") this.agy = null;
          why.push(`${name}: ${outcome.why}`);
      }
    }
    if (why.length === 0) return { problem: "No account of the user's makes images now." };
    const when = back === Infinity ? "" : ` The first one is back at ${minute(back)}.`;
    return {
      problem: `No image could be made now (${why.join("; ")}).${when} Tell the user, or go on another way.`,
    };
  }

  /** An account removed meanwhile stops its image, and the next one is asked. */
  private async ask(maker: Maker, request: ImageRequest, signal: AbortSignal): Promise<Outcome> {
    try {
      return await this.deps.store.uses.during(maker.account.id, (gone) =>
        this.askWhileThere(maker, request, AbortSignal.any([signal, gone])),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (!this.deps.store.uses.isClosed(maker.account.id)) throw error;
      return { kind: "unable", why: "the account was just removed" };
    }
  }

  private async askWhileThere(
    maker: Maker,
    request: ImageRequest,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const { now, wait } = this.deps;
    const started = now();
    let outcome = await maker.make(request, signal);
    for (const ms of AGAIN_MS) {
      if (outcome.kind !== "passing" || now() - started > LONG_TRY_MS) break;
      await wait(ms, signal);
      outcome = await maker.make(request, signal);
    }
    return outcome;
  }

  private async restsUntil({ id, kind }: Account): Promise<number | null> {
    const until = Math.max(
      this.resting.get(id) ?? 0,
      (await this.deps.store.limitedUntil(id, kind === "google" ? GOOGLE_MODEL : null)) ?? 0,
    );
    return until > this.deps.now() ? until : null;
  }

  private async nameOf({ id, kind, name }: Account): Promise<string> {
    const own = name ?? (await this.deps.store.reading(id))?.email;
    return own ? `${KIND_LABEL[kind]} ${own}` : KIND_LABEL[kind];
  }

  private async list(paseo: Paseo, metadata: Metadata): Promise<Maker[]> {
    const { store } = this.deps;
    const first = await this.deps.readFirst();
    const own = metadata[ACCOUNT_KEY];
    const rank = ({ id, kind }: Account) => (kind === first ? 0 : 2) + (id === own ? 0 : 1);
    const accounts = [...(await store.accounts("google")), ...(await store.accounts("codex"))]
      // One the user keeps for their own choice serves the chats they put on it.
      .filter(({ id, manualOnly }) => !manualOnly || id === own)
      .sort((left, right) => rank(left) - rank(right));
    const { config } = await paseo.config.get();
    const makers = await Promise.all(
      accounts.map((account) =>
        account.kind === "google"
          ? this.googleMaker(account, config.providers)
          : this.codexMaker(account, config.providers),
      ),
    );
    return makers.filter((maker) => maker !== null);
  }

  private async googleMaker(
    account: Account,
    providers: Record<string, unknown> | undefined,
  ): Promise<Maker | null> {
    if (!(await this.isGoogleSignedIn(account))) return null;
    const { store, host, makeGoogle } = this.deps;
    const base = providerEnv("google", providers, this.deps.env);
    const own = store.folder(account.id);
    const folder = isDefaultAccount(account) ? geminiHome(base) : own;
    const env = loginEnv(account, own, base);
    return {
      account,
      kind: "google",
      make: async (request, signal) =>
        makeGoogle({ command: await agyCommand(host()), env, folder }, request, signal),
    };
  }

  private async codexMaker(
    account: Account,
    providers: Record<string, unknown> | undefined,
  ): Promise<Maker | null> {
    const { store, makeCodex } = this.deps;
    const base = providerEnv("codex", providers, this.deps.env);
    const own = store.folder(account.id);
    const home = isDefaultAccount(account) ? codexHome(base) : own;
    if (!(await this.hasChatGptPlan(account.id, home))) return null;
    const launch = {
      command: cliCommand("codex", providers),
      env: loginEnv(account, own, base),
      home,
    };
    return {
      account,
      kind: "codex",
      make: (request, signal) => makeCodex(launch, request, signal),
    };
  }

  private async isGoogleSignedIn(account: Account): Promise<boolean> {
    const { store, now, isAgySignedIn } = this.deps;
    const state = (await store.reading(account.id))?.state ?? "unknown";
    if (state !== "unknown") return state !== "signed_out";
    if (!isDefaultAccount(account)) return isAgySignedIn(account);
    if (!this.agy || (!this.agy.signedIn && now() - this.agy.at > SIGNED_OUT_MS))
      this.agy = { signedIn: await isAgySignedIn(account), at: now() };
    return this.agy.signedIn;
  }

  /** A ChatGPT login, not an API key, on a plan that is not known to be the free one. */
  private async hasChatGptPlan(id: string, home: string): Promise<boolean> {
    const reading = await this.deps.store.reading(id);
    if (/^free$/i.test(reading?.plan ?? "")) return false;
    const text = await readFile(path.join(home, "auth.json"), "utf8").catch(() => null);
    // Codex may keep a login in the system's keyring: what was last read of it tells then.
    if (text === null) return reading !== null && !/^(?:signed_out|unknown)$/.test(reading.state);
    const tokens = parse(loginSchema, text)?.tokens;
    if (!tokens) return false;
    const claims = Buffer.from(tokens.id_token?.split(".")[1] ?? "", "base64url").toString();
    const plan = parse(claimsSchema, claims)?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
    return plan !== "free";
  }
}

/** What a request asks that this kind of account cannot do, or null. */
function lackOf(kind: ImageKind, { start, transparent }: ImageRequest): string | null {
  const { starts, formats, clear } = TAKES[kind];
  if (transparent && !clear) return "makes no transparent background";
  if (start.length > starts) return `starts from ${starts} images at most`;
  const other = start.find(({ format }) => !formats.includes(format));
  return other ? `does not start from a ${other.format.toUpperCase()} image` : null;
}

function parse<Schema extends z.ZodType>(schema: Schema, text: string): z.output<Schema> | null {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** In this computer's time, as the agent would write it. */
function minute(at: number): string {
  return new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(at);
}
