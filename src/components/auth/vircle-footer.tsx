import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";

const SITE = "https://www.vircle.com";
const link = "rounded-sm text-white/85 underline-offset-4 hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white";

/** The vircle.com footer, with the links that matter to a school using Halo. */
export function VircleFooter() {
  const t = useTranslations("VircleFooter");
  return (
    <footer className="bg-[#0a1230] text-sm text-white">
      <div className="mx-auto grid w-full max-w-6xl gap-8 px-6 pt-10 pb-8 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <a href={SITE} className="inline-flex items-center gap-3">
            <Image src="/brand/mascot-icon.png" alt="" width={36} height={36} />
            <span className="text-lg font-semibold tracking-[0.2em]">VIRCLE</span>
          </a>
        </div>
        <ul className="space-y-3">
          <li><a className={link} href={`${SITE}/for-school`}>{t("forSchools")}</a></li>
          <li><a className={link} href={`${SITE}/for-parents`}>{t("forParents")}</a></li>
        </ul>
        <ul className="space-y-3">
          <li><Link className={link} href="/privacy">{t("privacy")}</Link></li>
          <li><a className={link} href={`${SITE}/terms-of-use`}>{t("terms")}</a></li>
        </ul>
        <div className="space-y-3">
          <p>{t("needHelp")}</p>
          <a
            href="https://api.whatsapp.com/send/?phone=%2B601111176000"
            className="inline-flex min-h-10 items-center rounded-full bg-[#c92c7e] px-6 font-semibold text-white hover:bg-[#b02269] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            {t("whatsappUs")}
          </a>
        </div>
      </div>
      <div className="mx-auto w-full max-w-6xl space-y-1 border-t border-white/15 px-6 py-6 text-xs leading-relaxed text-white/75">
        <p>Copyright © 2026 Debit Circles Sdn Bhd (201801045959 (1307991-X)). {t("rights")}</p>
        <p>Malaysia: A-25-13, Menara UOA Bangsar, No. 5, Jln Bangsar Utama 1, Bangsar, 59000 Kuala Lumpur.</p>
        <p>Singapore: VIRCLE VENTURE PTE. LTD. (UEN 202503211H), 205 Balestier Road, #02-06, The Mezzo, Singapore 329682.</p>
      </div>
    </footer>
  );
}
