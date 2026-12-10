/**
 * Telegram -> Cloudflare Worker -> Apps Script relay  (free tier is plenty)
 *
 * Why: Apps Script answers every POST with a 302 redirect. Telegram does not follow
 * redirects, so it counts EVERY button press as a failed delivery, retries it with
 * growing delays and makes the next presses wait behind it. That is what makes the
 * spinner hang and the content arrive late.
 *
 * This Worker replies "200 OK" to Telegram within milliseconds, stops the button
 * spinner itself, and passes button presses AND bot commands (/bl, /cnee, /id) on to
 * Apps Script in the background (one retry if Apps Script hiccups).
 *
 * Setup (about 5 minutes):
 *  1. dash.cloudflare.com -> Workers & Pages -> Create -> "Hello World" -> Deploy,
 *     then Edit code, paste this file, Deploy.
 *  2. Worker -> Settings -> Variables and Secrets. Add (use "Secret" for the first two):
 *       BOT_TOKEN        the same token as TELEGRAM_BOT_TOKEN in Apps Script
 *       WEBHOOK_SECRET   any long random string (letters/digits only, e.g. 40 chars)
 *       APPS_SCRIPT_URL  your web app URL ending in /exec
 *       ACK_TEXT         optional toast text, default "Sending…" ("-" = no toast)
 *  3. In Google.js set  telegram.relayAnswers: true  (the Worker answers, not the script)
 *     and deploy a new version.
 *  4. Point the bot at the Worker (run once in the Apps Script editor):
 *       setTelegramWebhook("https://<your-worker>.workers.dev", "<same WEBHOOK_SECRET>");
 *  5. Run telegramStatus(): the webhook URL should be your workers.dev address and
 *     there should be no 302 error any more.
 */
export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") return new Response("ok");

    // Telegram echoes the secret you gave setWebhook in this header: rejects forgeries.
    if (
      env.WEBHOOK_SECRET &&
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
        env.WEBHOOK_SECRET
    ) {
      return new Response("forbidden", { status: 403 });
    }

    const raw = await request.text();
    let update;
    try {
      update = JSON.parse(raw);
    } catch {
      return new Response("ok");
    }

    const cq = update && update.callback_query;
    const hasMessage = !!(update && update.message); // /bl, /cnee, /id ... commands

    if (cq) {
      // 1) Stop the spinner right now (≈ 100 ms), independent of Apps Script speed
      const ack = env.ACK_TEXT === "-" ? "" : env.ACK_TEXT || "Sending…";
      ctx.waitUntil(
        fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/answerCallbackQuery`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ callback_query_id: cq.id, text: ack }),
          },
        ).catch(() => {}),
      );
    }

    // 2) Hand the real work to Apps Script in the background.
    //    Button presses AND commands: before, only presses were forwarded, so
    //    /bl and /cnee never reached the script through this relay.
    if (cq || hasMessage) {
      ctx.waitUntil(forward(env.APPS_SCRIPT_URL, raw));
    }

    // 3) A clean 200 straight away: Telegram sees success, never retries, never queues
    return new Response("ok");
  },
};

// Apps Script cold starts / hiccups happen: try once more before giving up.
// (Safe: the script ignores an update it has already handled.)
async function forward(url, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "text/plain;charset=utf-8" },
        body,
        redirect: "follow",
      });
      if (res.status < 500) return;
    } catch {
      /* retry */
    }
  }
}
