import type { ReactNode } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { Inbox, Megaphone, TicketCheck } from "lucide-react";

import { VircleFooter } from "./vircle-footer";
import { vircleColours, vircleFont, vircleWash } from "./vircle-look";

const FEATURES = [
  { key: "inbox", Icon: Inbox },
  { key: "news", Icon: Megaphone },
  { key: "tickets", Icon: TicketCheck },
] as const;

/** Halo's front page: what it does for a school, with the sign-in card (children) on the right, or first on a phone. */
export function LoginShowcase({ children }: { children: ReactNode }) {
  const t = useTranslations("LoginShowcase");
  const pink = (chunks: ReactNode) => <span className="text-[#d92f86]">{chunks}</span>;

  return (
    <div style={vircleColours} className={`${vircleFont} ${vircleWash} flex min-h-screen flex-col text-foreground`}>
      <header className="mx-auto flex w-full max-w-6xl items-center gap-3 px-4 pt-6 sm:px-6">
        <Image src="/brand/mascot-icon.png" alt="" width={40} height={40} priority />
        <span className="text-xl font-semibold">Vircle Halo</span>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        <div className="grid items-stretch gap-6 lg:grid-cols-[minmax(0,1fr)_25rem]">
          <div className="flex items-center lg:order-2">{children}</div>

          <section className="relative isolate flex min-h-[34rem] flex-col overflow-hidden rounded-[2rem] bg-[linear-gradient(#1d93f5,#bfe6ff_60%,#8aa84a_60%)] lg:order-1">
            <Image src="/brand/school-campus.webp" alt="" fill priority sizes="(min-width: 1024px) 700px, 100vw" className="-z-10 object-cover" />
            <div className="m-4 rounded-3xl border border-white/60 bg-white/80 p-5 backdrop-blur-md sm:m-6 sm:p-6">
              <h1 className="text-[1.75rem] leading-tight font-extrabold tracking-tight text-balance sm:text-4xl">
                {t.rich("headline", { pink })}
              </h1>
              <p className="mt-3 max-w-[34rem] text-base leading-relaxed text-[#1f2f63]">{t("intro")}</p>
            </div>
            <Image
              src="/brand/school-students.webp"
              alt={t("studentsAlt")}
              width={1382}
              height={884}
              priority
              sizes="(min-width: 1024px) 560px, 90vw"
              className="mx-auto mt-auto h-auto w-[92%] max-w-[34rem]"
            />
          </section>
        </div>

        <section className="mt-6 grid items-center gap-6 rounded-[2rem] bg-white p-6 sm:p-8 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <Image src="/brand/halo-desk.webp" alt="" width={720} height={612} sizes="240px" className="mx-auto h-auto w-48 lg:w-full" />
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-balance">{t.rich("featuresTitle", { pink })}</h2>
            <ul className="mt-5 grid gap-5 sm:grid-cols-3">
              {FEATURES.map(({ key, Icon }) => (
                <li key={key}>
                  <Icon className="size-6 text-primary" aria-hidden />
                  <h3 className="mt-2 font-semibold">{t(`${key}Title`)}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{t(`${key}Text`)}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <VircleFooter />
    </div>
  );
}
