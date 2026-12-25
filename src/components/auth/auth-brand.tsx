import Image from "next/image";

/** The Vircle mark and product name at the top of the signed-out pages. */
export function AuthBrand() {
  return (
    <div className="mb-3 flex flex-col items-center gap-2">
      <Image src="/brand/mascot-icon.png" alt="" width={56} height={56} priority />
      <span className="text-lg font-semibold text-foreground">Vircle Halo</span>
    </div>
  );
}
