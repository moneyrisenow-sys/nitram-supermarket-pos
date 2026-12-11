# NITRAM M-Pesa callback relay

**What it is.** When a customer pays an M-Pesa prompt, Safaricom reports the result to a public
`https://` address. A till on a shop counter has no public address, so this small program (a
Cloudflare Worker) is that address. It keeps each result until the NITRAM till collects it.

**What it is not.** It never talks to Safaricom, never holds your Consumer key, Consumer secret or
Passkey, and never decides that a sale is paid. NITRAM always asks Safaricom itself before it
completes a sale. The relay only tells the till "Safaricom has something to say about this prompt,
ask now".

**Cost.** It runs on Cloudflare's free plan for a shop's volume of payments. (Check Cloudflare's
current limits page; I could not read the exact free-plan numbers when writing this.)

> **Honesty note.** NITRAM does not count the relay as working until a real Safaricom callback has
> reached it and been processed. The M-Pesa settings page says "no real Safaricom callback has been
> received yet" until then. A passing "Test the relay connection" only proves the till can reach the
> relay. It does not prove Safaricom can.

Each shop (Nitram, Betta) uses its **own** relay, its own two passwords, and its own Till.

## One-time set-up (about 20 minutes)

The names of buttons in Cloudflare change from time to time. If a label below is not exactly there,
look for the closest one. Do not share your Cloudflare password or the two relay passwords with anyone.

1. **Create a free Cloudflare account** at cloudflare.com (use the shop's email).
2. **Create the Worker.** In the dashboard open **Workers & Pages**, choose **Create application**,
   and create a Worker from the simple "Hello World" starting point. Name it something like
   `nitram-callbacks`. Deploy it.
3. **Put the relay program in.** Open that Worker, choose **Edit code**, delete everything in the
   editor, paste the whole of the file `worker.js` from this folder, and **Deploy**.
4. **Create the storage.** Open **Workers KV**, choose **Create instance** (namespace), name it
   `nitram-callbacks-store`, **Create**.
5. **Connect the storage to the Worker.** Open your Worker, then the **Bindings** tab, **Add binding**,
   choose **KV namespace**, set **Variable name** to exactly `CALLBACKS`, pick the namespace you
   just made, and save.
6. **Find the Worker's address.** It looks like `nitram-callbacks.YOURNAME.workers.dev`. Write down
   only that host name (no `https://`).
7. **In NITRAM** (as Owner): **Settings, M-Pesa Prompt**.
   - Type the host name into **Callback relay address** and press **Save M-Pesa Settings**.
   - Press **Create the relay passwords**. Two long passwords appear **once**: `PATH_TOKEN` and
     `POLL_TOKEN`. NITRAM keeps its own copy in Windows protected storage and will not show them again.
8. **Back in Cloudflare**, on your Worker open the settings for **Variables and Secrets**, and add two
   entries of type **Secret** named exactly `PATH_TOKEN` and `POLL_TOKEN`, pasting the matching
   password for each. Deploy again if Cloudflare asks. (If you lose them, press **Create the relay
   passwords** again in NITRAM and paste the new ones. Old ones stop working at once.)
9. **Test the connection.** In NITRAM press **Test the relay connection**. It should say the relay
   answered and accepted the till password. If it says the password was not accepted, one of the two
   passwords in Cloudflare does not match.
10. **Prove it with a real payment.** Turn the M-Pesa prompt on, and press **Send a KES 1 test prompt**
    with your own phone. Pay it. When NITRAM has received and processed Safaricom's callback, the
    Callback relay line turns into "a real Safaricom callback has been received and processed". Only
    then is the callback side proven. (If you use Safaricom's Sandbox instead of Live, that proves the
    Sandbox only. Repeat with a KES 1 payment in Live mode before relying on it.)

## What the relay accepts

- `POST /cb/<PATH_TOKEN>`: Safaricom's result. Only a real-looking STK result is kept (size limit,
  required fields, safe characters). The same result sent again is kept once.
- `GET /pending`, `POST /ack`, `GET /status`: only with `Authorization: Bearer <POLL_TOKEN>`.
- Everything else, and any wrong password, gets the same "not found" answer.
- Results are removed only after the till confirms it has saved them, and otherwise after 14 days.

## Why the secret address matters

Safaricom does not sign its callbacks. Anyone who knows the address could post a fake "paid" result.
That is why (1) the address contains a long secret, (2) NITRAM never trusts a callback by itself: it
asks Safaricom for the real status before treating a payment as received, and (3) a callback that
disagrees with Safaricom's answer is never used and is shown to the Owner instead.

## Tests

`node .github/tests/relay.worker.test.cjs` runs the real `worker.js` against a stand-in for
Cloudflare storage. These tests are **simulated**. The relay has not run on Cloudflare yet.
