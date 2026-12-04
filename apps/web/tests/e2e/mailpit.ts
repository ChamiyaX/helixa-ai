/** Read emails captured by the local Supabase mail catcher (Mailpit). Local dev only. */
const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

type Summary = { ID: string; To: { Address: string }[]; Subject: string };

export async function waitForEmailLink(
  to: string,
  pathFragment = "/auth/confirm",
): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    if (res.ok) {
      const body = (await res.json()) as { messages?: Summary[] };
      const latest = body.messages?.[0];
      if (latest) {
        const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${latest.ID}`)).json()) as {
          HTML: string;
        };
        const match = msg.HTML.match(
          new RegExp(`href="([^"]*${pathFragment.replace(/\//g, "\\/")}[^"]*)"`),
        );
        if (match?.[1]) return match[1].replace(/&amp;/g, "&");
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No email with a ${pathFragment} link arrived for ${to}`);
}
