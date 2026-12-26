// /privacy: Halo's public privacy policy. No login needed; Meta's reviewers and message senders read it.
// The wording is approved by the Data Protection Office: change it only with their agreement, and update LAST_UPDATED.
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";

import { VircleFooter } from "@/components/auth/vircle-footer";
import { vircleColours, vircleFont, vircleWash } from "@/components/auth/vircle-look";

const LAST_UPDATED = "26 December 2026";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "How Vircle Halo handles WhatsApp messages and contact details, and how to ask for your data to be deleted.",
  robots: { index: true, follow: true },
};

const link = "font-medium text-primary underline underline-offset-4";

function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 space-y-3">
      <h2 className="text-xl font-bold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

const Mail = () => (
  <a className={link} href="mailto:dpo@vircle.com?subject=Delete%20my%20data">
    dpo@vircle.com
  </a>
);

export default function PrivacyPage() {
  return (
    <div lang="en" style={vircleColours} className={`${vircleFont} ${vircleWash} flex min-h-screen flex-col text-foreground`}>
      <header className="mx-auto w-full max-w-3xl px-4 pt-6 sm:px-6">
        <Link href="/login" className="inline-flex items-center gap-3">
          <Image src="/brand/mascot-icon.png" alt="" width={40} height={40} priority />
          <span className="text-xl font-semibold">Vircle Halo</span>
        </Link>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6">
        <article className="space-y-8 rounded-[2rem] bg-white p-6 leading-relaxed sm:p-10 [&_li]:pl-1 [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
          <div className="space-y-3">
            <h1 className="text-3xl font-extrabold tracking-tight text-balance">Vircle Halo Privacy Policy</h1>
            <p className="text-sm text-muted-foreground">Last updated: {LAST_UPDATED}</p>
            <p>
              Vircle Halo (“Halo”) is a product of Debit Circles Sdn Bhd (1307991-X), a company registered in Malaysia with its
              headquarters at 25-13 Menara UOA Bangsar, 5 Jalan Bangsar Utama 1, 59000 Kuala Lumpur, Malaysia. Halo is our customer
              messaging service, available at halo.vircle.tech. Businesses use it to receive and answer messages from their
              customers, including messages sent on WhatsApp. This policy explains what happens to that information. It applies
              together with the{" "}
              <a className={link} href="https://www.vircle.com/privacy-policy">
                Vircle Privacy Policy
              </a>
              .
            </p>
          </div>

          <Section title="Who is responsible for your information">
            <ul>
              <li>
                <strong>When you message a business that uses Halo</strong>, that business decides why and how your information is
                used. We store and process it on the business’s behalf. The business’s own privacy policy also applies.
              </li>
              <li>
                <strong>When you message Vircle</strong>, we decide how your information is used, and this policy applies.
              </li>
            </ul>
          </Section>

          <Section title="What we collect">
            <ul>
              <li>
                <strong>From people who send messages:</strong> WhatsApp phone number or WhatsApp identifier, profile name, the
                messages sent and received, and any photos, videos, voice messages, documents or locations shared. We also keep the
                time of each message and whether replies were delivered and read.
              </li>
              <li>
                <strong>Added by the business:</strong> notes, tags, support tickets and other contact details.
              </li>
              <li>
                <strong>From businesses that connect WhatsApp:</strong> their WhatsApp Business account and phone number details,
                message templates, and the access key that lets Halo send and receive messages for them.
              </li>
              <li>
                <strong>From people who use Halo at work:</strong> name, email address and activity in Halo.
              </li>
            </ul>
          </Section>

          <Section title="How we use it">
            <p>We use this information to:</p>
            <ul>
              <li>deliver messages and show them to the business you contacted;</li>
              <li>let the business reply, keep a history and follow up on requests;</li>
              <li>run automatic replies and other features the business turns on;</li>
              <li>keep Halo secure, fix problems and provide support.</li>
            </ul>
            <p>We do not sell WhatsApp messages or contact details, and we do not use them for advertising.</p>
          </Section>

          <Section title="Who we share it with">
            <ul>
              <li>
                <strong>The business you contacted</strong>, and other systems it chooses to connect to Halo.
              </li>
              <li>
                <strong>Meta</strong>, which provides WhatsApp. Messages pass through Meta’s service, and Meta’s own terms and
                privacy policy apply to it.
              </li>
              <li>
                <strong>AI service providers</strong>, only when the business turns on AI features. The conversation text needed to
                prepare a reply or summary is sent to the provider set up for that business.
              </li>
              <li>
                <strong>Companies that host and support Halo</strong> for us. Halo’s data is stored in Malaysia and Singapore. Backup
                copies are also kept in India.
              </li>
              <li>
                <strong>Authorities</strong>, when the law requires it.
              </li>
            </ul>
            <p>Some of these companies may be outside Malaysia.</p>
          </Section>

          <Section title="How we protect it">
            <p>
              Information travels to and from Halo over encrypted connections. WhatsApp access keys are stored encrypted. Photos and
              files from conversations are not public. Each business can see only its own conversations.
            </p>
          </Section>

          <Section title="How long we keep it">
            <p>
              We keep conversations and contact details while the business uses Halo, unless we are asked to delete them sooner.
              Copies in backups are removed within 45 days.
            </p>
          </Section>

          <Section id="delete" title="How to ask us to delete your data">
            <p>
              <strong>If you have messaged a business through Halo, or messaged Vircle:</strong>
            </p>
            <ol>
              <li>
                Email <Mail /> with the subject “Delete my data”.
              </li>
              <li>
                Tell us the WhatsApp number you used and the name of the business you messaged. Please do not send identity
                documents.
              </li>
              <li>We will ask you to confirm that the number is yours.</li>
              <li>
                We will delete your contact details, messages and files from Halo within 21 days and email you when it is done. If
                the request concerns another business, we will tell that business.
              </li>
            </ol>
            <p>You can also ask the business directly.</p>
            <p>
              <strong>If your business uses Halo:</strong> the workspace owner can download the workspace’s data, or ask for it to be
              deleted, under Settings &gt; Workspace &gt; Your data. The workspace is deleted after 30 days, and the owner can cancel
              before then. You can also email our Data Protection Office at <Mail />.
            </p>
            <p>
              We may keep information that the law requires us to keep, and will tell you if so. After a workspace is deleted we keep
              a limited record of the deletion and of the closed logins.
            </p>
            <p>
              Deleting data from Halo does not remove messages from your own phone or the copies held by Meta. You can delete those in
              WhatsApp.
            </p>
          </Section>
        </article>
      </main>

      <VircleFooter />
    </div>
  );
}
