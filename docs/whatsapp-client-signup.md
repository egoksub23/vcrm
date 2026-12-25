# WhatsApp client sign-up (Embedded Signup)

Lets a client connect their own WhatsApp number from **Settings > Channels > WhatsApp > Connection**, without copying tokens or IDs. The **Quick Connect** card stays hidden until the setup below is done.

## Set up once, in the Meta app

Meta only lets outside clients finish this after App Review approves Advanced Access (see [meta-app-review.md](meta-app-review.md)). Before that, only people with a role on the app can test it.

1. **Facebook Login for Business > Settings:** turn on Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth Login, Strict Mode for redirect URIs, and Login with the JavaScript SDK. Add Halo's address (for example `https://halo.vircle.tech/`) to **Allowed domains** and **Valid OAuth redirect URIs**.
2. **Facebook Login for Business > Configurations:** create a configuration with the **WhatsApp Embedded Signup** login variation, for the WhatsApp account asset, with `whatsapp_business_management` and `whatsapp_business_messaging`. If it offers a token expiry, choose **never**. Meta's ready-made template is named for a 60-day token, and Halo can't renew one: the client would have to connect again.
3. Copy the **configuration ID**.
4. **WhatsApp > Configuration:** subscribe to the `account_update` webhook field, which Meta asks for. Halo doesn't act on it yet.

## Set on the server

```
META_APP_ID=<the app's ID>
META_APP_SECRET=<that app's secret, first if there are several>
META_WHATSAPP_SIGNUP_CONFIG_ID=<the configuration ID>
META_WEBHOOK_VERIFY_TOKEN=<the Verify Token in the app's WhatsApp webhook settings>
```

Set the last one because numbers connected this way carry no verify token of their own: without it, Meta can only confirm Halo's address while a number that was set up by hand is still connected. A token saved on a number keeps working.

These are read when Halo runs, so a restart that loads `.env.local` is enough. `NEXT_PUBLIC_META_APP_ID` is no longer used.

## What happens

1. The client enters a 6-digit PIN: a new one, or the number's existing two-step verification PIN. Halo doesn't store it.
2. Meta's popup returns a one-time code (valid for 5 minutes) and the chosen account and number.
3. Halo's server swaps the code for a business token, then saves through the same route as manual entry: it refuses a number another workspace holds, verifies the number, registers it with the PIN, subscribes the account to webhooks, and stores the token encrypted.

If registration fails, for example because of a wrong PIN, the number is saved as disconnected with Meta's reason. The client can enter the right PIN in the form below and save.

## Limits

- Each client adds their own payment method in WhatsApp Manager.
- Numbers that stay in the WhatsApp Business app (coexistence) are not offered. If Meta returns one anyway, Halo saves it without registering it again.
- The site's content policy is report-only today. Before enforcing it, allow `https://connect.facebook.net` for scripts and `https://www.facebook.com` for frames and connections on this page.
