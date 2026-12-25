# Meta App Review pack: Vircle CRM (Halo)

Prepared 25 December 2026. App: **Vircle CRM**, ID `2607865716313133`. Business: **Vircle** (verified, Tech Provider terms accepted).

You need Advanced Access for two permissions. Each needs its own description and its own video:

1. `whatsapp_business_messaging`
2. `whatsapp_business_management`

Don't request anything else in this submission. Meta names unnecessary permissions as a common reason for rejection.

---

## 1. Before you record

- [ ] **Hide real customers.** Recording or giving reviewers access to the live workspace would show real chats. Use a separate demo workspace if you can. If you record with 6199, blur every other chat.
- [ ] **Set Halo to English** and have the login page open, signed out.
- [ ] **Have a second phone ready** with WhatsApp. It plays the customer.
- [ ] **Open the 24-hour window:** send "Hi, what time do you open?" from that phone to the Halo number shortly before recording. Without it, Halo can't send a normal reply.
- [ ] **Set up the screen:** record at 1080p or better, use the mouse where you can, and make the cursor larger. Meta suggests a screen width of 1440 or less.
- [ ] **No sound needed.** Reviewers don't listen, so add the captions below as on-screen text.
- [ ] **Never show** an access token, app secret or password on screen.

Meta also needs a successful API call for each permission in the 30 days before you submit, and can take up to 2 days to log it. A reply sent from Halo covers messaging. Creating the template in Video 2 covers management. If **Request advanced access** is greyed out, wait and check again.

---

## 2. Permission descriptions (paste these)

### `whatsapp_business_messaging`

> Vircle CRM (product name: Halo) is a customer support inbox used by businesses to answer their own customers on WhatsApp. Each business connects its own WhatsApp Business number to its own workspace.
>
> We use whatsapp_business_messaging to send and receive messages for that business. When a customer writes to the business's WhatsApp number, the message appears in the business's Halo inbox. A team member opens the conversation, types a reply and clicks Send, and our server sends it through the Cloud API from the same number the customer wrote to. We also use it to send approved template messages, to send and retrieve media, and to receive delivery and read updates.
>
> Without this permission, businesses using Halo could not receive or answer their customers' WhatsApp messages. Messages are visible only to authorised members of that business's workspace.
>
> The video shows a team member signing in, opening a customer conversation, sending a reply, and the reply arriving in the customer's WhatsApp app.

### `whatsapp_business_management`

> Businesses use Vircle CRM (product name: Halo) to manage the WhatsApp Business Account they have connected to their own workspace.
>
> We use whatsapp_business_management to access that business's own WhatsApp assets: to read its phone number details when a number is connected, to subscribe its account to our webhooks so that incoming messages reach its inbox, and to create, edit, delete and sync its message templates along with their approval status.
>
> Without this permission, a business would have to leave Halo and use WhatsApp Manager to prepare the templates it needs to contact customers outside the 24-hour customer service window, and we could not show whether a template has been approved. We only access accounts that a business has connected, and only that business's authorised administrators can manage its templates.
>
> The video shows an administrator signing in, creating a message template in Halo, submitting it to Meta, and the new template appearing in the list with its review status.

---

## 3. Video 1: sending a message

For `whatsapp_business_messaging`. Aim for 1 to 2 minutes. Show the phone beside the screen, by mirroring it or filming it, so the reply can be seen arriving.

| # | Do this | Caption |
|---|---|---|
| 1 | Show the Halo login page, signed out | Vircle CRM (Halo): a shared WhatsApp inbox for businesses |
| 2 | Enter the email and password, click **Sign in** | A team member signs in to their business's workspace |
| 3 | Click **Inbox** in the left menu | WhatsApp messages from customers arrive here |
| 4 | Open the test customer's conversation | The customer's message was received through the WhatsApp Cloud API |
| 5 | Show the same chat on the phone, before the reply | The customer's WhatsApp, before the reply |
| 6 | In Halo, type "Hi! We are open from 9am to 6pm." and send it | The team member replies from Halo |
| 7 | Show the sent message in the Halo conversation | Halo sends the reply using whatsapp_business_messaging |
| 8 | Show the reply arriving on the phone; hold for 3 seconds | The customer receives the reply in WhatsApp |

**Don't show templates in this video.** Meta rejects videos that cover more than one permission.

---

## 4. Video 2: creating a template

For `whatsapp_business_management`. Aim for 1 to 2 minutes. Sign in as an admin or owner.

| # | Do this | Caption |
|---|---|---|
| 1 | Show the Halo login page, signed out | Vircle CRM (Halo): managing WhatsApp message templates |
| 2 | Enter the email and password, click **Sign in** | An administrator signs in to their business's workspace |
| 3 | Click **Settings**, then **Channels**, **WhatsApp**, **Templates** | Templates belong to the business's own WhatsApp Business Account |
| 4 | Click **New Template** | The administrator creates a new template |
| 5 | Fill in the form with the values below, slowly | Name, category, language and message text |
| 6 | Click **Submit for Approval** | Halo submits the template to Meta using whatsapp_business_management |
| 7 | Show the "Submitted to Meta" message | Meta has received the template |
| 8 | Point to the new template and its status in the list; hold for 3 seconds | Halo shows the template's review status |

| Field | Value |
|---|---|
| Template Name | `appointment_reminder_demo` |
| Category | Utility |
| Language | `en_US` |
| Header | None |
| Body Text | `Hello {{1}}, this is a reminder of your appointment on {{2}}. Reply to this message if you need to change it.` |
| Sample values | `Aisha` and `5 January at 10am` |

This creates a **real template** in the connected WhatsApp account. You can delete it after the review. If the message on screen says "dry-run", stop: nothing was sent to Meta.

---

## 5. How reviewers get in (paste this)

> Vircle CRM is a web application. Users can sign in with an email address and password, Google or Microsoft. Meta login is not used to sign in.
>
> 1. Go to https://halo.vircle.tech/login
> 2. Enter the test email and password provided in this submission, then click "Sign in". If the form is hidden, click "Sign in with password" first.
> 3. To see messaging: click Inbox and open the conversation with the test customer.
> 4. To see template management: click Settings, then Channels, WhatsApp, Templates.
>
> The workspace contains demonstration data only.

- [ ] Create the demo workspace and a test login that has access **only** to it. The reviewer needs an admin role to open Templates.
- [ ] Put the login only in Meta's form, not in this file.
- [ ] Try the login in a private window. If Meta can't get in, it rejects the whole submission.
- [ ] Keep the last sentence above only if it's true.

---

## 6. Submit

In the [Meta app dashboard](https://developers.facebook.com/apps/2607865716313133/):

1. **Settings > Basic:** check the 1024 x 1024 icon (no Meta logos), category, contact email and privacy policy URL. Set the app purpose to **Clients** if asked.
2. **App Review > Permissions and Features:** find each permission and click **Request advanced access**.
3. Click **Continue the Request**.
4. Paste each description and upload its matching video.
5. Paste the reviewer instructions and enter the test login.
6. Answer the data handling questions (see below).
7. Click **Submit for Review**. A draft isn't reviewed.

Avoid changing the app's settings after you submit, as that can trigger another review.

### Data handling questions

These are declarations by the company, so whoever is responsible for data protection should answer them. Have this ready:

- the legal name and country of the company responsible for the data
- every provider that stores or processes messages, including hosting and any AI provider switched on in Halo
- whether public authorities have asked for user data, and how such requests are handled
- a **public privacy policy page** that covers WhatsApp messages. Halo's code has no such page, so use one on your company website or publish one first.

---

## 7. After you submit

- Meta's pages give two different times: about 24 hours on average, or up to a week.
- Once both permissions are approved, Meta should activate Vircle as a Tech Provider automatically.
- If it's rejected, keep the reviewer's exact wording. Fix that point and submit again.
- **Don't start onboarding clients on approval alone.** Halo's client sign-up has to be deployed, set up and tested first: see [whatsapp-client-signup.md](whatsapp-client-signup.md).

## Sources

- [WhatsApp App Review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review)
- [Submission guide](https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/app-review/submission-guide)
- [Screen recordings](https://developers.facebook.com/docs/app-review/submission-guide/screen-recordings)
- [Access Verification (no longer required)](https://developers.facebook.com/docs/development/release/access-verification)
