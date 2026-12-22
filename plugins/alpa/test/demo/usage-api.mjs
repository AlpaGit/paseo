// Loaded in the demo daemon with --import: answers the providers' usage endpoints from usage.json.
import { readFileSync } from "node:fs";
import path from "node:path";

const HOUR = 3_600_000;
const realFetch = globalThis.fetch;
const json = (body) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const inHours = (hours) => new Date(Date.now() + hours * HOUR);

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const local = /^https?:\/\/(?:127\.0\.0\.1|localhost)[:/]/.test(url);
  if (local) return realFetch(input, init);
  const login = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
  const usage = JSON.parse(readFileSync(path.join(process.env.ALPA_DEMO, "usage.json"), "utf8"))[
    login
  ];
  if (!usage) throw new Error(`The demo reaches no network: ${url}`);
  if (url.endsWith("/api/oauth/profile"))
    return json({
      account: { uuid: `user-${login}`, email: usage.email },
      organization: {
        uuid: `org-${login}`,
        organization_type: "claude_max",
        rate_limit_tier: "default_claude_max_5x",
      },
    });
  if (url.endsWith("/api/oauth/usage"))
    return json({
      five_hour: { utilization: usage.fiveHours, resets_at: inHours(2.2).toISOString() },
      seven_day: { utilization: usage.week, resets_at: inHours(usage.weekResetsIn).toISOString() },
    });
  return json({
    plan_type: "plus",
    email: usage.email,
    rate_limit: {
      primary_window: {
        used_percent: usage.fiveHours,
        limit_window_seconds: 18_000,
        reset_at: inHours(3.1).getTime() / 1000,
      },
      secondary_window: {
        used_percent: usage.week,
        limit_window_seconds: 604_800,
        reset_at: inHours(usage.weekResetsIn).getTime() / 1000,
      },
    },
  });
};
