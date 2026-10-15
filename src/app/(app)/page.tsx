import { redirect } from "next/navigation";
import { HOME_HREF } from "@/modules/registry";

export default function Home() {
  redirect(HOME_HREF);
}
