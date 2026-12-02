import Image from "next/image";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import PartnerSignIn from "@/components/partner/PartnerSignIn";
import { PARTNER_COOKIE, verifyPartnerToken } from "@/lib/partner/session";

export const dynamic = "force-dynamic";

export const metadata = { title: "Partner sign-in · Centient" };

export default async function PartnerSignInPage() {
  const token = (await cookies()).get(PARTNER_COOKIE)?.value;
  if (token && (await verifyPartnerToken(token))) redirect("/partner");

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface p-6">
      <div className="w-full max-w-sm rounded-3xl bg-surface-container-lowest p-8 shadow-[0_8px_32px_rgba(25,28,30,0.08)]">
        <div className="flex flex-col items-center text-center">
          <Image
            src="/logo.png"
            alt=""
            aria-hidden="true"
            width={72}
            height={72}
            priority
            className="drop-shadow-[0_4px_12px_rgba(0,109,61,0.25)]"
          />
          <h1 className="mt-4 font-headline text-xl font-extrabold tracking-tighter text-primary">
            Centient for partners
          </h1>
          <p className="mt-2 font-body text-sm text-on-surface-variant">
            Fund campaigns into escrow and follow them through. Testnet only.
          </p>
        </div>
        <div className="mt-8">
          <PartnerSignIn />
        </div>
      </div>
    </div>
  );
}
