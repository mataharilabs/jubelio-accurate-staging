import type { Metadata } from "next";
import { SetPasswordForm } from "@/components/set-password-form";

export const metadata: Metadata = { title: "Buat sandi" };

export default function Page() {
  return <SetPasswordForm />;
}
